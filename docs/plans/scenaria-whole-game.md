# Scenaria: a whole game from one concept

**Status:** active
**Area:** Scenaria
**Follows:** [Layers from the concept](concept-layers.md)
**Affects:** Animatica, Emotiona, Mechanaria

Proposed on Dec 27, 2026, after trials on three made-up games. It also builds on [the shared scene format](shared-scene-format.md), called the format plan here. On Dec 27, 2026 the owner released Slices 1 to 11 with 2a and 2b (Decision 21). Slices 2c and 3a are the second halves of 2a and 3, and released with them. Later that day the owner released Slice 8a and parked Slices 3 and 3a (Decision 28), and released Slice 6a (Decision 29). On Dec 28, 2026 the owner released Slice 13, and Slice 2d ahead of it (Decision 33). Slice 2e takes over 2d and finishes it, and is released with it. Every later slice is `proposed` and may not be built until the owner releases it. Switching the live site to the split and any update of its worker are not released. Merging a slice that changes Scenaria's code [deploys www.scenaria.app](../../apps/scenaria/AGENTS.md#deployment). No slice changes the database's tables, adds a hosted service or costs money by default. Slice 8a uses a subscription that the owner already has, within its allowance, and costs money only if the user chooses OpenRouter. Slices 1, 2a, 2b, 12 and 30 change how the live site makes pictures, and each needs the owner's word for that.

[Planning index](../plans.md) · [Summary](#summary-for-the-owner) · [Decisions](#decisions) · [Decided for the owner](#decided-for-the-owner-can-be-changed) · [Design](#design) · [Models](#models) · [Not proven yet](#not-proven-yet) · [What can start together](#what-can-start-together) · [Slices](#slices) · [Later](#later) · [Set aside](#considered-and-set-aside) · [Risks](#risks)

**Goal** One approved concept picture becomes everything the engine needs to play the game in landscape and upright, and it still looks like that concept.

## Summary for the owner

### The problem, and what fixes it

**The live site paints every piece again from words, so the scene no longer looks like the concept you approved.** You called that "absolutely not acceptable".

- **Slice 1 is the first fix, on the live site.** The local app can already split the concept itself into three layers. A test by hand with one of its models rebuilt your garden pond almost exactly. The live site was kept from this because of that model's license. It has the same license as the one the live site already uses, so keeping it out gained nothing. After Slice 1 the frame, background and lanterns are the concept's own. The lanterns are still one layer with the plants around them. **Your pond has now been built this way in the local app, and it kept the concept's look.** Six of its 15 cells were mostly hidden until **Fit grid** was pressed, and then none. But the splits are not reliable yet: in a separate trial with the same concept, all three ways were refused.
- **Slice 2a makes better concepts.** A plain drawing of the reel grid now guides the picture, together with new words. In a trial, all 30 concepts for five games had reels with a clear edge on all four sides. Words alone were not reliable. The reels are empty, because the app draws the symbols there. The guide is built switched off. You then said that most games want reels and not cells, so Slice 2c gave it five tall strips in place of 15 cells, compared that with the way before, and made it the local app's normal way (Decision 32). What stays weak is the two pieces at the sides: both were whole in only 19 of the 30. In a later trial, 43 of 48 concepts for twelve games were usable. It had named symbols, new words and stricter rules for the text, and it also counted a piece that stands in front of the frame. **The honest number is about 7 in 10.** On eight more games, each written once by these rules and never changed, 22 of 32 were usable: 14 of 20 on the first five, 8 of 12 on the next three. Every game had at least one usable concept in four, but only five of the eight had three. So you pick from several, and sometimes ask for more. With empty reels, Slice 2c's 12 concepts all had a clean board with clear edges, and both side pieces were whole and clear in 6 of them.
- **Slice 2b checks each new concept** before you can approve it. If the reels have no clear edge on a side, the concept is made again once, and you read why. Both reach the live site with a switch of their own, once you say yes to that.
- **Slices 15 to 17 fix it fully in the local app.** Each piece is cut from the concept and can be moved by itself. Slice 30 brings that to the live site.
- **No step falls back to painting from words.** If a piece cannot be taken from the concept, Scenaria stops, says so, and keeps the concept.

### What you get in the end

You write your idea in a sentence and choose the grid. An agent turns it into a full plan, with the place, the style, the pieces and the symbols, and you change what you like. Scenaria paints three concepts and you pick one, or ask for three more. It takes the picture apart, with each piece's own shadow and light, and lifts the symbols out of it. It paints what the pieces hid, and makes the logo, the missing symbols, the upright version and the bonus look. Each step that paints makes three tries, and you pick. You adjust shadows, reel windows and symbol sizes with sliders. The result goes into a game's folder for Mechanaria.

| Your list of a finished game | Where |
| --- | --- |
| 1 One source | Slices 2a to 2c, 8a, 15 to 17 and 19 |
| 2 Separate pieces | Slices 15 to 17, 23 and 27 |
| 3 Two layouts in one scene | Slices 4 and 25 |
| 4 A picture for every symbol | Slice 21 |
| 5 Shadows apart, set in Scenaria | Slice 17 takes them from the concept, Slice 24 adjusts them, and Slice 6a lets a light in the scene cast them |
| 6 Reel windows and overlay | Slices 9 and 22. The check in motion is Mechanaria's, in [Slice 6 of the format plan](shared-scene-format.md#slice-6-symbol-pictures-on-moving-reels) |
| 7 Wins | Slice 28 makes the pictures. Showing them needs a later Mechanaria plan |
| 8 Bonus look | Slice 26 |
| 9 Motion | [Animatica](animatica-studio.md) |
| 10 It plays in Mechanaria | Slices 5 to 8 of the [format plan](shared-scene-format.md#slices), tried with a new game in Slice 31 |
| 11 Right to ship | Slice 11 lists what each picture came from. Slices 3, 3a and 12, which look for models that may be sold with, are parked |

**About licenses.** Today's pictures, also on the live site, come from models with a non-commercial license. You may use the pictures. You may not run the models for revenue or in production. Your own testing is allowed. This is a reading of the text, not legal advice. **You need not decide anything about this now.** You called this a personal hobby project that is only exploring (Decision 27). It matters again before a game earns money, or before someone else makes pictures on the live site. [Slice 3](#slice-3-test-the-models-that-may-be-used) says what wakes the test of other models.

**A gap no plan fills yet.** Mechanaria cannot start a second game today. Buttons, readouts, sounds, wiring and math come from Mechanaria and Emotiona. Slice 31 waits for that.

### What starts first

**You released Slices 1 to 11, with 2a and 2b,** on Dec 27, and Slice 6a, the light that casts the shadows, the same evening. They can be built without another answer. Slices 2c and 3a are the second halves of the Slices 2a and 3 that you released. Slices 1 and 2a to 2c come first. The live site changes only after your answer to question 1. Slice 1 is merged, so the local app no longer paints a scene from words. The pond's splits and the memory check of [Slice 1](#slice-1-keep-the-concept-on-the-live-site) are done. **You also released Slice 8a, and parked Slices 3 and 3a** with their downloads (Decision 28). Slice 2c has made the guide the default of the local app, so Slice 2b can start.

**On Dec 28 you released Slice 13,** the steps behind the trial's games, and named its biggest fault: the symbols are not always cut off right at the frame (Decision 33). That comes first in it. **Slice 2e, ahead of it, mends the same fault in today's splits.** Its first half, Slice 2d, met the strict test on only one of five pictures that it had not seen, so it was not merged alone. Slice 2e finishes it, and counts only on new pictures.

### What you must decide, in this order

1. **Switch the live site to the split (Slice 1).** You see the garden pond built that way first. It changes your answer of Dec 26 to keep the present way there. That the live site is your own testing for now follows from Decision 27. It still needs your yes to the switch itself, and one update of its worker. The same update can bring Slices 2a and 2b. They have a switch of their own, which still has to be moved to version 5. It uses no license that the live site does not use today. **I recommend to wait:** the pond's scene looks right, but a separate trial of the same concept was refused in all three ways. On three concepts with the guide, Step by step and Combined each worked three times (Slice 2c), and Slice 2e mends the edge of the reels first.
2. **Release Slices 1 to 11, with 2a and 2b.** Done on Dec 27. Slices 3 and 3a are parked since then, so nothing is downloaded.
3. **Which models.** Nothing to decide now. Slice 13 is released (Decision 33). It uses the models that made the trial's games, and they are on the image host already.
4. **The screens.** Mockup revision 7 has eleven screens. It adds the box for the idea and the plan that the agent writes from it. You liked the direction of revision 6, but can only judge a screen by using it (Decision 24), so none is approved. Slices 14, 18, 19, 21, 22 and 24 to 27 each still wait for your yes to their screen. My proposal for when you release them: a yes to build a screen is enough, it comes to the local app first, and you change it after you have used it. The live site gets a screen only after that.
5. **A second update of the live site's worker,** before Slice 15 stores the first new kind of record.

## Why

- **The plain example is a garden pond at dusk, made on the live site.** The owner called the concept "beautiful". It shows a carved dark wood frame with gold corners on stone pillars, a formal pool, and two matching copper lanterns. The built scene had a plain gray picture frame, a wild lake, and two different pale stone lanterns. Nothing in it came from the concept. Each piece was painted from its own words.
- **The same picture was then taken apart by hand and put together again,** on Dec 27. The frame and both lanterns were cut from the concept, and the background was emptied behind them. The rebuilt scene differs from the concept by 0.17 of 255 on average. Each of the three removals was usable in 3 of 3 tries. This proves the method, not the allowed models: the removals used Kontext dev, in the same step that the local app's splits use. Slice 13 uses it too.
- **It also showed what is still missing.** The pillars' feet were hidden behind plants, so the cut ends there and it shows when the frame moves. A stub of stone stayed behind. The left lantern's warm light stayed on the path. The opening is only 39% of the picture's width, too small to play in. Nothing bounded the reels at the bottom, and nothing noticed.
- **Words alone do not bound the reels reliably. A drawn guide does.** Today's words bounded the pond's reels in 0 of 3 new concepts. Asking for a plain, dark, empty panel did it in 3 of 3, but over four games in only 4 of 12. Naming a symbol for each cell did it in 11 of 12, with the right grid in about 5. Then a flat gray drawing of the grid guided the picture. Over twelve games it gave a closed 5 by 3 board in 43 of 48 concepts. The other five came from words that name a building or a machine: four slot machines and one pane of glass. Over five games, with one free text each as a user writes it, the reels had a clear edge on all four sides in 30 of 30.
- **The guide does not help the pieces at the sides.** Both were whole and clear in 28 of the 48 concepts and 19 of the 30. Tall figures lean on the frame or are cut by the picture's edge. Sometimes the second piece is missing. Objects and small animals do better.
- **A later pass did better, with several changes at once.** It asked for small side pieces, named six bright symbols, and followed four rules for the text ([Words that worked](#words-that-worked)). Then 43 of 48 concepts were usable, and at least 3 of 4 for each of the twelve games. Here a piece that stands in front of the frame counts as usable, because it can be cut out whole. Two of the four rules were found on two of these games, so those two prove less. **The honest test came after it:** eight new games, each text written once by the rules. 22 of 32 concepts were usable: 4, 4, 3, 3, 3, 2, 2 and 1 of four. Ten failed: six with a side piece missing or in the wrong place, five with writing or numbers on signs or symbols, two with dim symbols, and three of the ten had two faults. Sharper sentences against writing and dim symbols changed nothing with the same seeds. So another seed is the cure, and **Three more tries** is part of the normal way.
- **Symbols, shadows and light are already in the concept.** Enlarged four times and cut out, 73 of 75 symbols came out clean, in the light of their scene. Sheets painted for the same games matched the scene in only three of five. The difference between the concept and the emptied background is each piece's own shadow and its light on the ground. It looked better than a simple soft patch drawn by rule in all five games compared. It was not compared with the two-part drawn shadow of Decision 17. The planner and the trial judged this. The owner then chose it as the start (Decision 23).
- **A symbol appears in a cell only when the request names it.** "Things that belong to this place" left the cells empty in 15 of 15.
- Even split into three layers, a host or a logo cannot move by itself, the symbols are three shapes drawn by code, and there is no upright layout, bonus look or symbol picture. Today's concept request asks for a "large ornate rectangular frame" with a fixed grid of 5 by 3. It knows neither the game's real grid nor its symbols.
- The trials made all of this by hand for three made-up games, and one was played in Mechanaria's engine. The look held.

## Decisions

The owner's own words, Dec 26 to 28, 2026. Slices cite them by number.

1. "I'm more worried about proving that Scenaria can generate the assets for a game. I think that's priority #1." The goal is "being able to generate a cohesive, high-quality premium slot game."
2. "I still do like the idea of generating a concept image and then extracting elements out of it."
3. "Even in games where we want some slight overlap between elements, when generating the concept we should be generating elements with no overlap."
4. "often, iGaming slots are primary played in portrait."
5. The logo is "probably made on its own". Lettering: "I'm less worried about text right now. I feel like we can tackle this later".
6. Static art is "good enough yes, but the shadows are pretty mid". Shadows are set in Scenaria: angle, blur, strength and position, case by case.
7. A painting tool "to indicate the cap is part of the statue, not part of the background".
8. The reel mask is separate and can be adjusted in Scenaria. For a game with one window for each cell: "an overlay being on top of each symbol with feathered edges, really playing into the effect", which was "a success and looks great!"
9. Asked whether the next version should have a thinner frame, so the symbols can be much bigger: "yes". Asked whether that thin frame looks right: "Yes, I think so". Its windows are 82 to 83% of a cell's width and 77% of its height.
10. Bonus looks are "decent". In a dark realistic game, on tinted symbols: "Plain even looks fine". In a bright cartoon, a repainted piece "looks properly accented by the surrounding environment", while a tint looked like "an overlay over it".
11. Symbols painted large from the start: "I'd say those symbols look premium enough for this iteration. Rendering them at higher sizes seemed to help a lot."
12. Asked about rebuilding one dark, realistic game at twice the size: "Yes, rebuild" it "at twice the size. I agree, that's the safe size."
13. "Yes to all four": one small shared file for each game with its id, title and math, created first; the list of 11 points for a finished game; the order of planning; and Slices 2 to 6 of [Scenaria's shared interface](scenaria-shared-ui.md) go first, while Animatica's slices that touch the format wait.
14. "Everything is approved to be merged on green. If a question pops up, have you or it come up with the best answer, do not wait for me."
15. **The concept's look must stay.** On the pond's concept beside the scene that the live site built: "You can try running the round trip on this. What is on the right in the side-by-side is absolutely not acceptable". The right side was the scene painted from words.
16. "Are symbol states an effect with sliders, not a second painted set?" "Yes, I'd say so. I could see a combination".
17. "Can the shadow tuner reach a good shadow?" "I think so. This is a pretty amazing tool and idea." The tool has the two parts under [Shadows](#shadows).
18. **Pieces come from the approved concept.** On the scene painted from words, and the one put together from the concept's own pieces: "I want to make sure we're clear. The top right is BAD. Completely unacceptable. The bottom right is very acceptable, worth working with."
19. **Something bounds the reels on all four sides, already in the concept.** "We want the initial concept to have the bottom frame, not try to hack it in after the fact." Then, more exactly: "I also want to be careful about imposing the rule of needing 4 rails; the furnace is a good example of where there wasn't an explicit bottom 'frame' -- we just need some sort of geometric divider". The furnace is a frame from one of the trial games. On a bottom bar added to the pond afterwards: "Really good attempt... But I think this is not worth the attempt; we want to start with a good concept generation".
20. On the pond as a game that looks playable: "Close, but has some issues, like not having the bottom frame. However, if it did, we'd be very close. It shows we're heading in the right direction". Asked whether to put it into the engine: "No. It was a good test."
21. Asked to release the first part, "13 slices (1 to 11, plus 2a and 2b)", with about 29 GB of downloads and about 28 GB more only if the first set fails, and told that the local Scenaria stops painting from words with Slice 1: "Yes you may. Note that the brainstorm is doing a pretty long run, too, which should take priority". So the brainstorm's run has the graphics card first.
22. On symbols lifted from the concept beside symbols painted on a sheet: "Honestly, both look good, I could see the answer changing depending on the concept/luck/etc". On a trial game's frame in wood or in dark iron: "Not much of a difference, and it'd depend on the theme. For this one, I'd choose iron, the symbols pop more."
23. Asked whether shadows should start as the concept's own, with the drawn ones as the second choice: "Yes".
24. Asked which of the ten screens of mockup revision 6 they approve: "hard to say right now until I use it more, but this is good progress, just keep in mind we make more discoveries, tweaks to workflows, etc". So no screen is approved, and the screens stay easy to change.
25. On painting several concepts and picking one: "I think that's a necessary evil, not everything will be perfect the first time." Then: "accepting raw human-input as prompts might not be sufficient, and we might need an agent to transform the user-input prompt into something more usable?" So a round stays at three concepts with **Three more tries**, and an agent writes the plan from the idea ([From an idea to a plan](#from-an-idea-to-a-plan)).
26. "For most slot games, we want reels not cells." So the normal look is one tall strip for each reel, without lines between the rows, and a window for each cell stays a choice for some games. A trial the same evening held it at the first try ([Words that worked](#words-that-worked)). What this plan says about cells in the guide and in the words of Slice 2a describes the earlier trials.
27. On models that may not be used commercially: "That's okay, we're just in exploration, this is really just a personal hobby project."
28. Asked whether Slice 8a may be built and whether the test of other models can be parked: "Ok and as a back-up I'm open to using OpenRouter for LLM calls too, but prefer using subscription". So Slice 8a is released, with the subscription as the normal way and OpenRouter as a second choice that only the user makes. Slices 3 and 3a and their downloads are parked, not dropped.
29. On a small demo where every piece's shadow turns away from a lantern that can be dragged: "Well damn then. Let's make that a feature in Scenaria then!" Shortly before: "I just want to caution against us forgetting about the ultimate task at hand here." So Slice 6a is released, small and beside the main line, and no other slice waits for it.
30. On the same demo with every piece shaded like a solid body: "Looks cool, but ends up looking like some 3d demo and we lose that premium slot game feel. I'm really looking for just the dynamic, soft shadows". But "it does have its place for some elements or scenes, for example the graveyard symbols look pretty cool. It'd be nice to adjust these". So the light only casts shadows, and shading is a later choice for a single piece or symbol, off at the start ([Slice 9a of the format plan](shared-scene-format.md#slice-9a-shading-for-a-piece-or-a-symbol)).
31. The light is a choice, because not everyone wants it and not every game needs it. It can also be the sun: "soft, subtle shadows that match the light source sell a picture". Shadows get an amount of their own, from 0 to 1.
32. Asked whether version 5 of the concepts and Step by step become the local app's normal way, with the splits of Slice 2c in view: "Yes" (Dec 28, 2026).
33. Asked whether the games that the trial made by rule are the quality to reach: "I'd say so! The biggest issue is the reel frame masking of the symbols, it's not always perfect" (Dec 28, 2026). So Slice 13 is released, and this point comes first in it. Slice 2e brings the same to today's splits, ahead of it ([Where the symbols end](#where-the-symbols-end)).
34. On the light's controls in a preview of Slice 6a: "the light controls look good" (Dec 28, 2026). The measurement on a phone moves to the slice that shows the light to players, because Slice 6a is only in the local app.

## Decided for the owner, can be changed

- **Three tries for each step that paints, and a person picks** (Decision 25). Scenaria measures and says what it measured. It never picks.
- **The agent only proposes words.** It paints nothing, picks nothing and never changes a field that the user has set. The form works without it.
- **The three-layer methods stay** for every scene that has them. New games start with the new way only after a fair comparison (Slice 29).
- **A shadow starts as the concept's own** (Decision 23). A shadow drawn from sliders (Decision 17) replaces it where the user wants, such as for a piece that was moved far. That one is made by code in the app's server, and the same code shows it live in the browser.
- **A symbol starts as the concept's own too,** because that needs no picture from a model. Missing ones are painted into the concept's board and lifted the same way. A large sheet (Decision 11) is one click away, and the user picks for each symbol with both side by side (Decision 22).
- **A frame can be tried in another material** that fits the theme, and the user picks with the symbols in view (Decision 22). Scenaria never changes it by itself.
- **A missing side piece may be added to a good concept by one edit,** with three tries. Three more concepts are offered first, because the added piece nearly always stands in front of the frame. This is not done for a missing side of the reels (Decision 19).
- **Twice the concept's size is the normal size for every game** (from Decision 12, which was about one). Symbols are lifted or painted large and only ever scaled down.
- **Both layouts get a painted margin,** 1536 × 864 around 1152 × 672, and 896 × 1536 around 672 × 1152 ([Sizes](#sizes)).
- **The names of the symbols are typed in Scenaria** until the shared game file exists. A small command, not a button, copies a finished scene into a game's folder.
- **Item 7 gets three pictures now:** a win marker, a coin and a big-win piece, without lettering or digits.
- **Design decisions that change.** The named slice updates [Scenaria's design brief](../scenaria/design/README.md). The live site's lines in D15 and D55 change with Slice 1. D12 and D63, a draw order for each orientation, give way to one shared order (Slice 4). D9 and D46, three layers and stand-in symbols, get pieces and symbols (Slices 17 and 21). D17 gains shadows from the concept and stored settings (Slices 17 and 24). D40, one orientation first, ends (Slice 25). D15's default changes with Slice 29.

## Design

Merging the plan approves this section, but no slice.

### From words to a scene

1. **Plan the game.** The user writes an idea, and an agent fills in the rest ([From an idea to a plan](#from-an-idea-to-a-plan)): place and mood, style, colors, title, host, side piece, frame, grid, kind of windows, whether there is a bonus look, and one line for each symbol of the math, with the id that the math uses.
2. **Concept.** Code draws a guide that holds only the grid. The request asks for pieces that stand clear of each other and limbs clear of the body (Decision 3), room for the logo, a thin frame, a large board with a tall strip for each reel and named symbols in even rows, and no text ([Words that worked](#words-that-worked)). Three tries, one pick. Each try's reel area is checked first ([Edge of the reel area](#edge-of-the-reel-area)).
3. **Take it apart.** Each standing piece is cut out whole. The frame is cut together with its symbols, and the symbols are then edited out. The background is emptied once for each piece. What the piece's removal changed around it is its shadow and its light, and code keeps both as soft layers of their own.
4. **Paint past the edges.** The emptied background gets its margin. A concept with black bands of its own has them painted out here.
5. **Open the scene.** Code puts the pieces together without symbols. That one picture is enlarged four times and halved, and the pieces are taken from it under their own enlarged outlines, so they fit as before. From here on it is an ordinary scene with undo, locks and history.
6. **Add the rest, in any order:** logo, symbols, windows, shadows, upright, bonus look, win pieces.

**What keeps the concept's own pixels looks right. What is repainted far from it looks cheap.** So a try never replaces the whole picture. Code takes only the pixels under a piece's outline and its shadow or light, with a soft border, and leaves the rest as it was. No model is known to leave the rest alone by itself.

### From an idea to a plan

The words that work follow rules that nobody would guess, such as open ground on both sides of the reels, or no tower beside a street of towers. In the later trials, an agent wrote the texts by these rules. So a person should not have to know them (Decision 25).

- **The user writes the idea in their own words,** such as "a pirate game at sunset", and chooses the grid. A list of symbols can be given with the ids that the math uses. Without one, the agent proposes names.
- **One reply fills the whole plan,** each part in its own field: a place with open ground on both sides, a style, colors, a title, a small figure for one side, a thing for the other side that cannot be taken for scenery, the frame's material, and the symbols with the six that the concept paints. The agent gets [rules of its own](#the-agents-rules).
- **The place becomes a calm stage, and the subject lives in the pieces.** A busy street, a shop or a room turns into open ground with the town far behind. What was special about the place moves into the figure, the thing beside the reels, the frame and the symbols. This is a trade: the picture works far more often, but the place itself is only hinted at. The page names it as a change, like every other one, and the owner has not judged it yet.
- **What the user said stays.** If a wish breaks a rule, the agent takes the nearest thing that works and says so beside the field: "Your lighthouse became a brass ship's lantern, because a tower at the side gets lost in the scenery." One click puts the user's own words back. Nothing is changed silently.
- **The user reads the plan and can change every field before anything is painted.** **Suggest again** works for one field or for all, and leaves the fields that the user has changed. Painting starts only with the user's own click.
- **The idea is kept word for word** beside the plan it became.
- **Code checks the form of the reply, not its taste:** every field is there, is of the right kind and is not too long, there are at most six symbols for the concept, and ids that the math gave are unchanged. One code fence around the whole reply is accepted. A reply that fails is asked for once more, and the second request names the fields that were wrong. Whether the ground is open, or a thing carries writing, only the user can see.
- **The agent is a text model that the owner already pays for.** The local app starts a command line program on the same computer, signed in with the owner's subscription, as [Emotiona's chat](emotiona-ai-chat.md#the-owners-worker) does. That took about four seconds for a reply there. Scenaria uses the same program with its own small piece of code, because a product does not use another product's. Only this one program is supported. Its path and its model are settings. The conditions are the same as there: only the owner uses it, each idea is a new conversation, it has an off switch, and it never uses paid credits.
- **The program is kept apart from the app,** because it can use tools on the owner's computer and an idea may be text copied from elsewhere. It gets only the environment that it needs, so no key of the app. It starts without a shell, in an empty folder of its own outside any repository, and without its own tools and the owner's instructions, skills and tool servers, as far as it lets them be switched off. The idea is passed to it as data and never as part of a command. One idea at a time, for at most 60 seconds, and then the program and everything it started is ended.
- **OpenRouter is the second choice, and only the user makes it** (Decision 28). If the subscription's program is missing, signed out, too slow or out of allowance, the page says which. It then offers OpenRouter, if a key is there, with the name of the model and about what one plan costs, which is a fixed estimate kept beside the model's setting. The app never changes over by itself, because this costs money. The browser remembers the choice until the user changes it, and the page always shows who answers. The default model is the one that Emotiona's chat uses there, at about a tenth of a cent for each message, and is a setting.
- **The key for OpenRouter** is made by the user on OpenRouter's site, with a limit on spending. A command of the local app takes it once, without showing it, and keeps it in a file of its own beside the local database. So it is in no database, backup, job or picture. It is never sent to the browser, never logged, and not handed to any program that the app starts. A second command removes it. Emotiona's sign-in page for members is not needed for one user on one computer.
- **With neither,** the user fills in the form by hand.
- **Only the local app has it.** The live site gets **Plan a game** with Slice 30, where the form is filled in by hand.

### The agent's rules

A trial wrote down rules for an agent and tried them on plain ideas. One model wrote the ideas, a second one saw only the rules, and each result was painted twice. With the first version, 7 of 24 concepts were usable. With the second, on eight ideas that the rules had not been written for, 12 of 16 were clearly usable and the other 4 were doubtful. The figure was painted in all 16. Texts written by hand gave 9 of 12. Two later additions, marked below, have not been through a full round. The rules stand in one file of the app, and may still change. **That file has every rule below, and no shorter version of them.** The first test of Slice 8a showed why: most of the faults were in lines that had been left out.

**In general.** Keep the user's subject, mood and time of day. If a rule takes something out of the place, such as a crowd or a car, it moves into the figure, the thing, the frame or a symbol, or is left out. Never change a wish silently. When a wish breaks a rule, pick the nearest thing that works, and report the field, the user's words and the reason. That includes a room or a busy street that becomes open ground, an event such as a fair that is left out of the place, and an action that the figure no longer does, such as painting a wall. A word for the mood, such as "sleepy" or "windy", and the time of day stand in `placeAndMood`. A title alone does not keep them. A field that the user has set stays unchanged. When **Suggest again** asks for one field, every other field stays as it is. Never add a title, a logo or words to the texts that are painted. The plan's `title` is a field of its own.

**The language.** Every text that is painted is in English, also when the idea is not, because the words around it are English and a few of these rules ask for an English word. The title and the reasons are in the language of the idea. The user's words are quoted as they were written. Names that the user gave stay as they are.

**The place (`placeAndMood`), the style (`artStyle`) and the colors (`colors`):**

- `placeAndMood` names the open, empty ground, then what is far behind it, then the light. The ground is grass, sand, snow, rock, ice, a wooden deck, a stone terrace or a quay. An idea that plays indoors, on water, in the air or in space gets the nearest open ground, such as a landing pad on the moon. An idea that plays under water may keep an open sandy sea floor. Nobody has painted that yet.
- Behind it is only scenery, small and far: hills, sea, sky, trees, a skyline, or one building as an outline. For a town, the ground is outside it, with the town far on the horizon.
- `placeAndMood` never names people, crowds, traffic, vehicles or animals, or anything that moves or flies. It also never uses the words busy, crowded, rush, street, shop, market, stall, sign or neon. These were painted as crowds and signs with writing. A mood of neon light comes from the colors.
- It names no building, hall, stage, machine or screen as the place.
- `artStyle` names one art style in plain words, without the name of an artist, a studio, a game or a film.
- `colors` names three colors. In a dark scene, such as night, dusk, storm or thick fog, one of the three is bright and warm, and `placeAndMood` names a warm light on the ground.

**The frame (`frame`):** a solid material with one or two details, such as wood, stone, metal, ice, bone, rope, cloth or brick. It starts or ends with the word "surround", as in "carved stone surround", so that it fits the words for the concept. There are no creatures, people or plants on it, and no neon, light bulbs, screens or machine housings. *Not tried in a full round:* if the theme has a machine, no chrome or polished metal either, because a whole slot machine was painted. Wood, leather or painted boards take its place.

**The figure (`host`):** "a small", a word for its body such as plump or stout, who it is, one bright piece of clothing or one thing in its hand in a named color that stands out from the scene, and "standing, facing the viewer". *Facing the viewer was not tried in a full round.* Without it, some figures were painted from behind.

- Only one creature or person. If the idea has several, pick one. It stands on its own feet on the ground. It does not sit, ride, fly or swim, and it stands on top of nothing.
- A thing that came alive, such as a walking teapot, becomes an animal or a person of the theme, because it was painted as a plain thing.
- There is no writing on its clothes.

**The thing on the other side (`sidePiece`):** "a separate", and then one solid thing with a wide base that stands on the ground and reaches about to the figure's shoulder: a barrel, a basket, a chest, a drum or a big pot.

- It is not thin like a pole, not low or flat, and not much larger than the figure. A truck becomes a hand cart.
- It is nothing that the place has many of, such as a rock among rocks.
- It carries no writing. A machine with a dial or buttons is only used if the idea names it, and then "with no lettering".

**The symbols (`symbols` and `conceptSymbols`):** without a list from the user, propose ten different things of the theme, and pick six of them for the concept to paint. Each name has two or three words, and the first one is a color or a material. A material comes first only if it says a bright color by itself, as gold and copper do. So it is "red wooden oar" and not "wooden oar". All ten keep these rules, except that only the six need colors and outlines that differ from each other.

- Each is one solid thing that can be held. No scenes, people or living creatures. A small figure of one is fine.
- None carries writing or numbers: no coins, cards, maps, scrolls, books, tickets, envelopes, signs, dice, clocks, banners, sevens or bars. If the idea is about one of these, things from the same activity take their place.
- Each has a strong, bright color, and no two of the six share one. By day, at most one of the six is black or very dark. In a dark scene, none is black, gray, dark brown or white like bone, and each has a bright color or is of bright metal.
- The outlines of the six differ clearly, with at most one that is round like a ball and one that is long and thin.
- They are thick and not thin or lacy, so no web, net, smoke, feather, leaf, key or stick.
- None repeats the figure or the thing.

If the user gives a list of symbols, their names and ids stay unchanged. The agent picks up to six of them that keep these rules best, and reports each picked one that breaks a rule.

**Before it answers,** the agent goes through these rules once more, for each field, for each of the ten names and for each wish in the idea.

### Words that worked

These are the trial's words, for the models that Slice 13 uses. Another model may need others.

**Four rules for the text about the game,** which hold for a text by hand too. [The agent's rules](#the-agents-rules) go further.

- It names a place, an art style and colors. It names no building, stage or machine, because that is then painted in place of the board.
- **The place has open ground on both sides of the board.** Over water, the pieces at the sides were left out: 1 of 4 concepts was usable, and 3 of 6 with the same pieces on paved ground.
- A figure is written as "a small …". The second piece is a thing that cannot be taken for scenery, so no tower in a street of towers.
- Six kinds of symbols are named. The trial tried no other number. Kinds that carry writing in real life, such as scrolls, signs or cards, bring writing into the picture. Coins often come with a mark.

**The concept,** with the parts in braces from the plan: "{place, style, colors}. Straight-on landscape slot game illustration. Keep all three pieces fully within the picture, each freestanding with a visible gap around it and completely separate. Nothing overlaps them or obscures their feet or edges. The two side pieces are small, shorter than the board, each shown whole from top to base, standing on the ground beside the board with open ground between it and the board, never in front of the board and never at the picture edge. Place {left piece} on the left, the {frame} in the center, and {right piece} on the right. The center is a wide flat dark reel window holding exactly {five} tall reel strips side by side, separated only by thin vertical dividers, with no horizontal dividers and no boxes around the symbols. Each reel shows {three} symbols stacked one above another with even spacing, so the symbols line up in {three} even rows: {five} symbols across and {three} down. The symbols repeat {six kinds}. Every symbol is bright and clearly lit against the dark reel behind it. Leave clear open scenery above the board. No logo, text, letters or numbers anywhere." Words of praise or light, a request for large symbols, and boxes for the side pieces in the guide made it worse or did nothing. Outlines for them were ignored by a weak guide and painted as stone eggs and glowing ovals by a strong one. So a guide cannot hold the side pieces, and a missing one needs a new seed.

**Reels, not cells** (Decision 26). The guide keeps the frame and the opening and shows one strip for each reel, with thin lines between them and none between the rows. On four games that were new to these words, with three seeds each, all 12 concepts had five strips without a line between rows, and the symbols in three even rows. The top and bottom of the frame closed the reels in all of them. 9 of 12 were usable, about as many as with cells, and the faults were the same ones that come with the seed. So a reel's place comes from the opening, and a symbol's place from dividing the reel evenly. A guide with only the outer edge was worse: one board of 12 stayed empty and one had letters for symbols. It is not used.

**For a game with a window for each cell,** the older words stay, with the guide that has rows: "The center is a wide flat dark board with exactly {5} columns and {3} rows of straight, evenly spaced cells: {five} symbols across and {three} down. One distinct centered symbol per cell, repeating {six kinds}. Every symbol is bright and clearly lit against its dark cell." All counts in this plan that are older than Decision 26 were made with these.

**When a game keeps losing a side piece,** the picture is described as three parts side by side: "The picture has three parts side by side. In the left part, alone on open ground: {left piece}, small, shorter than the board, shown whole from top to base. In the middle part: the {frame}, around a wide flat dark board. In the right part, alone on open ground: {right piece}, small, shorter than the board, shown whole from top to base. Open ground lies between each side piece and the board, and nothing overlaps the three pieces or hides their feet or edges." Then the grid and the symbols, as in the words above. It was tried with cells only. The trial also ended with "Every surface in the picture is plain and unmarked", which is left out here, because it empties the board. Both pieces were there in 30 of 32 concepts, and one game went from 1 to 4 usable of four. But the board came out empty, dim or written on more often, so with named symbols only 16 of 32 were usable, against 22. Without that last sentence, on four of the games, it was 5 or 6 of 16, against 10. So this is the second choice there. **With empty reels it was tried as version 4 of Slice 2c and is out,** because the scenery showed on three of twelve boards.

**A board that is lit from inside is the most promising look for bright symbols.** The words for three parts then say "around a wide flat display case lit from inside" in place of the dark board, and for the symbols: "Each cell is a small lit niche with its own warm lamp, and the object in it is fully lit and colorful, the brightest part of the picture." The symbols were bright in 44 of 44 concepts, also in a night scene. On the eight new games 22 of 32 were usable, as many as with the first words, because a side piece was still lost in some games. Naming both pieces again at the end helped one such game and cost others, again 22 of 32. **It is not ready.** One whole game was built from such a concept. The scene held, and the cells were emptied cleanly in 3 of 3 tries. But only 8 of 15 symbols could be lifted, because dark ones are lost against a lit back. Emptying the cells also switched their lamps off, so dark symbols were dim again on the reels. Two things might cure this, and nobody has tried them: remove only the symbols and keep the lit backs behind the reels, and outline symbols in a way that does not depend on brightness. The owner has not said yet whether they like the look. So no slice may take for granted that cells are dark, and the words stay easy to change.

**No single wording worked for every game.** The best one gave at least three usable of four in 15 of 18 games whose text was never changed, and in 5 of the 8 newest. Three different wordings each gave 22 usable of 32 on those eight. Other words only change which fault appears, so the way to a good concept is several tries and a pick, and not a search for better words. **The seed decides** the frame, the scenery, whether and where each side piece is painted, and signs in the scenery. **The words decide** whether cells are dark or lit, how bright the symbols are, and their kinds. So a missing side piece needs a new seed, as every one of **Three more tries** has. With the same seed and the words for a lit board, the trial got nearly the same place with bright symbols. "Blank" or "unmarked" anywhere in the words empties the board. Sentences that only ask for brightness did not help a night scene. A guide with a disc in each cell gave cells full of coins, so the guide draws nothing inside the cells.

**The edits.** The edit model paints a thing that is named and ignores what is not, such as "contact shadows".

**Two edits that name cells were tried with cells only:** painting other symbols into the board, and replacing symbols. For reels, their words name the reel strips and the vertical dividers between them in place of the cells and their lines. A trial of that is running, and Slice 13 takes its words.

- **Remove a piece:** "Remove {piece} completely, together with its shadow and its light on the ground. Where it stood, continue the scenery behind it, with nothing standing there. Do not add any object. Keep everything else exactly as it is, with the same colors and lighting." It was clean in 18 of 18 tries in bright scenes and 19 of 27 in dark ones, with a usable try for every piece.
- **Empty the reels:** "Remove every symbol from the reels, leaving each reel strip flat, dark and completely empty. Keep the frame, the reel window, the thin vertical lines between the reels, the colors and the lighting exactly as they are. Add nothing." It was clean in 6 of 6 tries on three games. The strips, the lines between them, the frame and the scenery stayed.
- **Empty the cells:** "Remove every symbol from the board, leaving each cell flat, dark and completely empty. Keep the frame, the board, the lines between the cells, the colors and the lighting exactly as they are. Add nothing."
- **Add a missing piece:** "Add {piece}, shown whole from head to feet, standing on the ground to the {left} of the board with a gap between it and the board. Paint it in the same style and light as the picture. Keep the board, its frame, every symbol and the scenery exactly as they are. No text." A piece that was missing was added in 22 of 22 tries, in the picture's style. In 19 of them it stood in front of the frame's edge, also when the words gave its size and asked for a wide gap. Where a wrong small figure stood in its place, the edit took that away and added nothing, in 4 of 4. For a thing, write "from top to base" in place of "from head to feet".
- **Paint other symbols into the board:** "Replace the symbols on the board with these six kinds, one per cell, repeated across the {fifteen} cells: {kinds}. Paint them in exactly the same style, material, colors, glow and size as the symbols that are there now. Keep the board, the cells, the frame and everything else exactly as they are. No text." All 8 boards showed the kinds, and the look held in 3 games of 4.
- **Supports in upright:** "Add two sturdy supports under the board that carry it down to the ground, made of the same material as its frame. Add the soft dark cast shadow of the board and of its supports on the ground, falling the same way as the light in the scene. Keep the board, its frame, every symbol and the scenery exactly as they are, in the same place, size and colors. Add nothing else. No text." It worked in 7 of 10. The other three had dark posts or a shadow that was far too black, so the user looks and may ask for more.
- **Clear writing:** an edit that names the one sign or the one symbol worked in 3 of 3. One that asked for all writing to go, or for every sign to be blank, emptied part or all of the board in 10 of 12, so it is never asked that way.
- **Replace dim or numbered symbols:** the words for other symbols above, but in place of the sentence that asks for the same style, glow and size: "Each is a solid, brightly colored object that fills most of its cell, clearly lit against the dark cell, with no letters, numbers or writing on it." It mended 5 of 8 boards, some with flatter symbols than the concept's. Kinds that carry writing in real life kept it in 4 of 4, and other kinds in their place helped in 2 of 4.

### What whole games by rule showed

On the night of Dec 28, 2026, a trial made whole games from plain ideas, with rules in place of a person's picks. **These are findings, not decisions.** The trial judged the quality itself. The owner then took it as the quality to reach, with one big fault (Decision 33).

**Ten new ideas.** Eight became a built game at once. The other two stopped at the check of the concept, and became games after their text was written again with the check's reasons. The trial would show nine of the ten in landscape. **That holds for still games.** Only six of the ten have two side pieces that are whole and can move. In two the prop was cut in half, and in two it is unclear. Two rules were mended while it ran, and two games were built again with them, so this is not yet proof that one fixed set of rules does it. A game took 15 to 17 minutes of the graphics card and 19 to 21 pictures.

| What was tried | Result | Where it goes |
| --- | --- | --- |
| **A check of the whole concept,** with four searches by name and a count of the symbols by code | Of the 27 concepts that it passed for 20 themes, one was unusable. It also refused 10 of 33 that a person would keep. For two later themes it refused every try, and in both a picture picked by hand became a good game | Slice 19, as a note on a try, never as a refusal |
| **A new seed when the check fails** | 19 of 20 themes had a passing concept within four tries, 1.7 on average. The last one needed another text, not another seed | Slice 19, as advice to change the text. Nothing is painted again by itself |
| **The whole piece, not only its named part.** A search for a figure can find only its clothes | Held on three games after an upper limit was added. Without the limit, the board was taken along with a side piece. A rebuild with this rule mended two figures of two. It did not mend a prop made of two things, such as a basket with cushions, in 0 of 2 | Slice 15 |
| **The opening on uneven or dark ground** | A tolerance that tightens step by step held on three dark scenes. One game with painted lamps on its reels still needed another way | Slice 13 |
| **A thin rim of light behind each symbol,** made by code | Good in four games at half strength. In two of them it kept dark symbols readable on dark reels. At full strength it looks like a sticker. Asked for in words, it failed in 6 of 6 | Slice 22 |
| **Sharpening the colors of a symbol,** once and lightly, after it was made as small as it is shown | A small gain in four games, no harm. Scenaria stores symbols larger than they are shown, and that was not tried | Nowhere yet |
| **An upright picture painted from the finished concept,** with the pieces moved and the reels emptied to one flat panel | The best upright pictures of the trial. 6 of 8 were worth showing, one of them with a second figure at the edge. No rule found every doubled piece. A model that looks at the picture named the copies that the rule had missed. One edit then took the figure and the prop out in 12 of 12 pictures of nine themes | [Later](#later) |
| **The painted light as a layer of its own** | Worked on three scenes: a campfire, a forge and a lantern. Two kept a faint haze, smoke or patch | [Later](#later) |
| **A logo painted on its own from words** that name the theme's material | 14 of 14 spelled right, for seven games, each in its game's material. One had a stray mark. With the board as a picture to follow, 6 of 8 were right and all looked alike | Slice 23 |
| **The game's own figure in another pose** | Cheering worked for 6 of 7 figures, two of them only after code matched the color. Other poses failed more often. A figure that does not stand and face the viewer fails | [Later](#later) |

### What a concept leaves open

**An approved concept that leaves a side of the reels open,** like the pond's, is first offered to be made again. The user may still go on with the frame as it is, and set one window by hand. No edit adds a missing side (Decision 19). Edits on the frame's own pixels stay: thinner bars, or a plain board in the opening. A new frame is never painted from words.

**What the concept hides is missing from a cut piece.** The pond's frame looks right in its place. When it is moved, the pillars end where the plants were. The scene page names such a piece. Slice 27 completes it: three tries paint the hidden part, and only that part is taken. Until then it is a known limit.

**A piece keeps its shadow and its light.** The glow inside its outline, such as a lit lantern, stays in its picture. What it throws on the scenery becomes two soft pictures of its own, a shadow and a glow, which the scene format already has. They move and scale with the piece.

- **Where the concept is darker than the emptied background close to a piece, that is its shadow. Where it is brighter, that is its light.** Other pieces are left out. The trial looked 56 pixels around each piece, ignored differences under 12 of 255, and let both layers fade out at the end of that reach. It kept the shadow only at the ground side, below 60% of the piece's height, because small errors of the removal showed as blotches higher up.
- **It works only between the concept and the same concept with patches.** Two pictures that were edited apart differ everywhere. So the bonus look cannot have its shadows this way.
- **A shadow fits the place where the concept had it.** For a piece that is moved far, or turned, the user takes a [drawn one](#shadows).

### Edge of the reel area

In the concept, something with a clear edge bounds the reels on all four sides: a rail, a ledge, a block of cells, or the edge of a panel (Decision 19). It need not be a frame.

- **A guide puts the opening in a known place,** so the check can be simple code without a model. Along each of the four sides, close to where the guide drew it, it looks for a clear edge over most of the length. An edge somewhere else does not count, such as a shore below an open frame. A soft change of light is no edge either.
- **If a side has none, the concept is made again once,** with a new seed, and says why: "Made again: nothing bounded the reels at the bottom." If the second fails too, the job stops, says why and offers another go. Nothing without an edge is offered for approval.
- **A concept made without the guide is not checked,** because nobody knows where its reels should be. That is every concept of version 1: the pond's, all from before the guide is switched on, and new ones where it is off.

### Tries and picks

- **One job is one step with three tries,** saved one by one, as a split saves its stages today. An interrupted job goes on only when the user says so, and keeps what it has.
- **A failed try is an answer.** It is recorded as failed and the job goes on. Today `settle` sends a rejected picture twice more before `exhausted` may move on. A job of tries allows no resend, so `exhausted` runs at the first rejection. Nothing is sent again by itself, with one exception: a concept whose reels are not bounded, once.
- **No job waits for a pick,** so the queue is free and the user can pick days later. Ready tries can be looked at while the job runs. A pick, and **Three more tries**, need every job of the step to be at its end: completed, cancelled, blocked or failed. A paused or interrupted job can still go on, so the user cancels or dismisses it first. It keeps its good tries.
- **The first job of a step is the step.** A job for three more names that first job. The pick is written only on the first job: a try of any of them, or **Keep it as it is**. It goes through `publishResult`, because the journal check compares results. It holds its request id, and the choice and request id of the pick that it replaces. The choice alone is not enough, because a user can go back to an earlier one. So the second of two tabs gets a conflict, and an old request that comes again never replaces a newer pick. **In a scene, a pick is one ordinary edit with undo.** The scene then says which picture is in use, and the job's result holds no second answer. A newer concept does not close an older one. The user can still pick from it or ask for three more, and that changes only its own step.
- **The game plan is part of the first concept job's payload and never changes.** A changed plan is a new concept job. The areas of the pieces are part of the payload of the job that takes the picture apart. A form that was not sent lives in the browser.
- **What Scenaria says about a try:** how much changed outside the piece, whether hardly anything changed at all, and for a concept how far its grid is from the guide, how large its opening is and how open its windows are. It also says when cells are empty and when the picture has black bars at the top or bottom. Both checks need no model and were right in 47 and 48 of 48. Bars and empty cells come with the seed, so **Three more tries** is offered first. **No check knows for sure whether both side pieces are there and whole.** The first one refused 16 of 38 good concepts. [A better one](#what-whole-games-by-rule-showed) let almost nothing bad through, but still refused 10 of 33 good ones. So the user looks, and a check only adds a note.
- **A saved try carries no private data.** The image host writes its whole workflow into a picture. Scenaria strips that today for concepts and refinements only, and does it for every try when it is saved.

### New records and rollback

Backup and recovery of the whole server refuse receipts of edits, job results, chat actions and scene starts that they do not know. So new kinds have the same limit for rollbacks as [new parts of a scene](shared-scene-format.md#compatibility-and-rollback).

- **All new record shapes are defined in Slices 4 to 8,** before anything stores one. A step's name is text, so a later kind of step is no new shape. They are written before the owner has seen the screens, and may still change while nothing is stored.
- **The game plan got three optional fields before anything stored one:** `artStyle`, `colors`, and `conceptSymbols`, which names at most six ids from its `symbols`, each once. The trial's [rules for the text](#words-that-worked) need them, and Slice 7 was merged without them. A small pull request of its own (#807) added them. No new game plan can be stored while `wholeGame` is off. Restoring a backup may bring back a plan that the backup holds, because a backup must always be restorable. A plan without the fields stays valid. Once the first game plan is stored, a rollback must not go past the commit that brings these fields. So the hosted app, the hosted worker and each local Scenaria need that commit before then.
- **Slice 13 adds the kinds of operation** that a whole game needs and that a step cannot name yet. They follow the same rules, so they have to be in before Slice 15's gate too.
- **The game plan's `windows` gets a third value, `columns`,** one strip for each reel, and it is the start. Slice 8a adds it, and it has to be in before Slice 15's gate too. Slice 9 draws it already, as windows with a space between the reels and none between the rows.
- **A fourth optional field, `idea`,** holds the user's own words (Slice 8a). It has to be in before Slice 15's gate, and the same rule for rollbacks holds for it.
- **A server setting, `wholeGame`, is off by default.** While it is off, the server refuses the new edits, jobs and restores, and the worker refuses the new steps. Only the local app may turn it on until Slice 30.
- **A light in a scene (Slice 6a) has the same rule.** Its scenes and its edits need the release that has the format plan's Slices 9 and 9b and Slice 6a. The setting that Slice 15 turns on for lasting projects also brings the light. So if Slice 6a is merged first, the gate of Slice 15 includes all three. If Slice 15 is first, Slice 6a keeps the light out of lasting projects until every reader on that list runs such a release.
- **Slice 15 stores the first new record.** Its gate is that plan's list: the hosted app, the hosted worker and each local Scenaria run a release with Slices 4 to 8, 8a and 13 here, all four added fields of the game plan, Slice 6a here if it is merged, and Slices 1 to 4 there, with its Slices 9 and 9b if Slice 6a is merged. After that a rollback must not go past that release, which its pull request names.

### Edits

- Today's edits write the landscape layout only. **Move, resize, show and hide, and opacity get an optional layout.** Draw order, locks and pivots stay shared.
- **A picture and everything made for it change together,** in one edit: the piece, its upright and bonus pictures, its shadows and its lights. It can cover several pieces, because a new cutout changes the piece and the background. A set that leaves one out is refused by name.
- **A shadow or a light with its own picture knows its piece.** It is the piece's child, or it names it with the format's `castBy`. So a set finds it, a locked piece protects it, and two tabs that change a piece and its shadow get a conflict, also when one only moves the piece. The same holds for a light.
- **Removing a piece takes its shadow, its light and its entries in looks and in upright along,** and restoring brings them back. Both carry the whole record of each picture, because today's restore refuses a version with other elements or pictures.
- **One rule for every undo and redo of the new edits,** which are those of Slices 4 to 6, with a layout or behind `wholeGame`. It is careful on purpose. One function gives the parts that an edit touches, as they were before it and as it left them. Undo and redo, the stored way back and the check of a receipt all use that function, and none of them compares in its own way. A new edit stores what this needs in an optional part of its command and of its way back. Both are refused while `wholeGame` is off.
  - **It holds whole parts, not single fields:** the whole symbol, the windows, the overlay, the piece, or the entry in a layout or a look, with everything that depends on it. The locks on these parts, on their parents and on their children belong to it too. A list whose order means nothing is put into a fixed order first.
  - **If any of this differs in the newest version from what the edit left, undo is refused.** It names the part that changed, and changes nothing. So it sometimes refuses where it could have worked, but it never overwrites a later change in silence. Changes to other parts never stop it.
  - **Locks are read from the newest version, without exceptions.** A lock that was set or taken off since then refuses the undo until it is back as it was. One that was there already counts by its kind, as for any edit, and the user can still confirm. Setting a lock stays one of today's edits. Its undo compares only that lock, only the user can do it, and no lock stops it, because a locked piece could not be unlocked otherwise.
  - **What an undo or a restored version would bring back goes through the same checks as a new edit.** So a grid out of range cannot come back, and the upright layout cannot be taken away while a look still has upright pictures. A backup is not checked this way, because it must always be restorable.
  - **It is tested with generated series of edits.** Code makes them from a fixed seed: an edit, some other change, then undo. Either the parts are exactly as before the edit and nothing else has changed, or undo is refused and nothing has changed at all.
  - Two tabs that edit at once keep today's stricter check first. Today's edits, which have no layout, keep what they store and how they are undone, so old records pass recovery.

### Pictures made by the app's server

Windows and shadows are drawn by code when a slider stops. The worker takes one job after another, so they would wait there behind picture making, and a picture from the browser would have to be trusted. One shared helper does it in the server (Slice 20). The receipt stores the request to draw, so a repeat is recognized before anything is drawn. Then the helper checks version and locks, draws in a separate thread with a deadline, and saves all pictures and the edit in one transaction. If the scene has changed meanwhile, it refuses, and the panel draws again. The hosted app draws one picture at a time. The browser runs the same code at a smaller size while a slider moves.

### Reels

- **Windows** are one strip for each reel, which is the normal way (Decision 26), one opening without lines, or one for each cell. They have a space between them and rounded corners. Code draws the gray mask. Painting by hand stays.
- **The overlay** is a dark soft edge inside each window: darkness, softness, reach.
- **How open a window is:** its width and height as a share of its cell. Below 80% of the width or 75% of the height, a warning shows with the size on a 390 pixel wide phone. These numbers and the next ones are one setting in Slice 9. A cell of a 5 by 3 grid is about 72 pixels wide there, so an 80% window is about 57.
- **How large the opening is.** The guide starts with 49% of the picture's height, and 9.2% of its width for each column, up to 46%. That is the size that the trial proved for a 5 by 3 grid. A cell is then about 106 × 110 in the concept, about 170 pixels at 1920 × 1080, and about 61 wide on a phone held sideways. On an upright phone it is about 72. The pond's opening would give 52. An opening of 59% by 59% held the grid too, but pushed the pieces at the sides out of the picture. Slice 13 also tries 55% of the width by 58% of the height. If the pieces at the sides come out whole as often, that becomes the start, and a cell is about 73 on the phone held sideways.
- **The opening is measured before the user picks.** If a side lies more than 8 pixels inside the guide, a warning shows, and **Three more tries** is offered first. It never blocks the pick.
- **A frame's opening is found in the picture whose reels were emptied,** by code and without a model. The search starts at the middle of each symbol's place and spreads over pixels that stay close to the color of the reels. For reels, it keeps one strip for each reel where the painted dividers are clear, and closes faint lines, which then stay behind the symbols ([Where the symbols end](#where-the-symbols-end)). For a game with one window for each cell, each cell keeps an opening of its own, so the bars between cells stay in front of the symbols. The trial tried it on two games with reels and none with cells. It found the whole opening on both, and followed uneven edges such as carved ornament. The found shape becomes the mask, as if it had been painted by hand, and the user can change to drawn windows.
- **When the opening is found, the reels are built from three layers.** The empty reels are at the back. Then come the symbols, cut off by the mask, with any overlay above them. The frame with its opening cut out along the painted inner edge is in front. The mask reaches about 3 pixels past that edge, behind the solid frame, and the empty reels reach about 8 pixels past it on every side, both at the concept's size. So the frame's own painted edge cuts off a symbol in motion, and nothing looks masked. The trial built two games this way, and 3.1% and 1.9% of the picture were visibly different from the concept.
- **When no opening is found,** such as where the frame leaves a side open or the color of the reels runs into the frame, the frame stays whole and stands behind the symbols. There is no separate layer of empty reels. The windows are measured once and then set by hand, and their mask cuts off the symbols.
- **Windows are measured once and then set by hand.** Measuring by darkness went wrong in the trial, where a bar was as dark as the opening. So all rows get one height and all columns one width, and the user adjusts them.
- **A thin frame comes from the concept's own frame.** An edit for thinner bars worked in 2 of 3 tries. So did one that changed only the material, from wood to dark iron, and kept the shape and place. A new frame painted from a drawing failed in 3 of 3.
- **Symbols** have one size for all, a size of their own where needed, and a soft shadow under each.

### Where the symbols end

The owner's biggest point about the trial's games (Decision 33). It holds for every way to build a scene: today's splits (Slice 2e), the models' steps (Slice 13) and the scene made of pieces (Slices 16 and 17), and in each layout that the scene has.

- **The opening follows the painted inner edge of the frame,** with its curves and ornaments. It is no rectangle, and no even margin is taken off all sides.
- **The inner lip belongs to the frame.** The lip is the thin painted edge between the frame and the board. It lies in front of the symbols, so a symbol passes under it.
- **Nothing shows between the symbols and the frame.** In a scene made of pieces, the mask and the board reach behind the lip, and the frame's own edge makes the cut. In today's splits, the mask and the frame meet in one soft edge, and that edge lies on the painted one.
- **Painted dividers between the reels stand in front of the symbols** where they are clear enough to split the opening into one strip for each reel. Where they are only faint lines, the opening is one piece and the symbols pass over them. The code decides this by the number of strips that it finds.
- **At rest each symbol is whole in its row and inside its strip.** The rows and columns are laid into the part of the opening that can be seen, not into the outline of the mask.
- **The frame may throw a soft shadow on the reels.** Code makes it from the opening, and it is the scene's overlay. The symbols themselves do not fade at the ends of a reel, because a fade hides an opening that is too small.

**A trial tried this on 13 games** (Dec 28, 2026), after the owner's words. Built the old way, with a rectangle, a symbol could cover 52 to 100% of the lip in all 13. Built from the painted opening, it covered none. In pictures of a real spin, the changed pixels of the lip fell from 6 to 9% to under 1% in the three games compared. Four games were used to set the rule, nine were not. On two upright pictures the same rule worked without a change. Arched and stepped boards are untested. The trial's own count uses the opening that its rule found, so it cannot see an opening that ends too early. Measured later against edges that someone else marked on five of these games, the rule ran over the frame on no side. On three of the five it ended too early on at least one side. That is why the measures below use another edge.

**Four measures make this a check that can fail.** They compare the finished layers with an inner edge that the finder did not make: the true one in a made-up picture, or one that someone else marked by hand on a real frame before the finder ran. The opening here is what can be seen of the reels: where the mask is open and no frame covers it.

1. **Lip under symbols:** no opening outside that inner edge. Lines between the reels do not count. In a made-up picture there is none, apart from the soft edge. On a real frame the opening ends at most 2 pixels past the marked edge, along at least 95% of each side.
2. **Gap:** no board inside that edge that a symbol cannot reach. The limits are the same. In a corner it may be more. A clear divider between reels or a bar between cells is no gap.
3. **In a spin:** solid test tiles without a space between them fill the reels. At rest and at every step of one cell, nothing changes outside the mask, on the solid frame or on a solid piece in front of it. Within the width of the columns, every pixel of the opening that is fully open and has no piece in front of it is covered. A game whose symbols or shadows are larger than a cell also runs with tiles of that size.
4. **Whole at rest:** the box of each cell's symbol lies completely in the opening, in every row and column and in each layout.

The measures judge the drawing in the browser and the worker's drawing alike.

### Shadows

- **First the concept's own** ([how](#what-a-concept-leaves-open)), with its strength as the only slider. The rest here is the drawn shadow that can replace it.
- **Two parts** (Decision 17). A contact shadow is a soft dark patch where the piece meets the ground: strength and width. A cast shadow is the piece's own outline laid on the ground: direction, length, softness, strength, and how it fades with distance. `propContact` in the shared library already finds the line of the ground for a start.
- **Around them:** falls on ground, wall or nothing, and a color. All can differ in upright. **Use on every piece** copies them.
- **The settings are stored in the artwork record of the shadow's picture,** never in the scene format.
- **A third choice is the scene's light** (Decision 29, Slice 6a). It is there only if the user adds it (Decision 31). A lantern, a fire or the moon has a place in the scene, and the sun has a direction. The shadow of each piece that takes it turns away from it and gets longer, softer and fainter with distance. The piece's own picture stays as it is painted (Decision 30). It has two uses: seeing at once how a piece sits while a scene is arranged, and night or bonus looks. Each piece has one of the three, never two, and the start stays the concept's own (Decision 23). How it is stored and drawn, and what it cannot do, is in [the format plan](shared-scene-format.md#a-light-in-the-scene).
- A shadow is soft, so it is stored at the concept's size and placed at twice the scale. A symbol's shadow keeps the size of its symbol, as the format asks.

### Sizes

A 2560 × 1440 window and a 1290 pixel wide phone are the largest screens this plan paints for. With an opening of 60% by 66% of the concept in landscape, and 92% of the width in upright, one cell is:

| Grid | 1920 × 1080 | 2560 × 1440 | Phone, 1290 wide | Largest symbol, at 90% of the cell |
| --- | --- | --- | --- | --- |
| 5 by 3 | 222 × 238 | 296 × 317 | 237 | about 270 |
| 6 by 5 | 185 × 143 | 247 × 190 | 198 | about 180 |
| 3 by 3 | 370 × 238 | 494 × 317 | 396 | about 360 |

- **Symbols from the concept** are about 420 pixels wide after enlarging, enough for every row above. One that is small in its cell looks softer than the frame beside it. No later step cured that in the trial.
- **Symbol sheets.** Six on 1152 × 768 gives symbols of about 300 pixels, enough for the first two rows. Four on 1024 × 1024 gives about 400, for a grid that needs more. A 4K screen draws a 5 by 3 symbol at about 400, so it looks a little soft there.
- **Pieces** are painted at 1152 × 672. A finished background is 3072 × 1728, or 1792 × 3072 in upright. That is more than a picture may have today, so the limits rise, but only for the enlarger's results and the cutout of the enlarged board ([Slice 13](#slice-13-add-the-models-for-a-whole-game)).
- **The margins** fill the window by [the format's rule](shared-scene-format.md#layouts) from 4:3 to a long phone in landscape, and from 3:4 to a long phone in upright.
- **Memory.** Today's drawing code needs about 170 MB for one such background, and the editor keeps every picture decoded. The limit for a whole game is 400 MB of decoded pictures in the browser and 700 MB for the worker, which may use 1 GB on the live site. The means are simple: load only the layout and look on screen, and never hold three full pictures at once.

### What this game still needs, and the mockup

**What this game still needs** is a short list on the scene page. It reads the scene, `sceneWarnings` and the records of the pictures, and says which of the first eight points are met and what is missing. It names pictures whose model does not allow commercial use. It blocks nothing.

Mockup revision 7 has eleven screens. The owner has not approved it yet, so it is not in this repository. A slice that builds a screen has that as its gate. The approved page is then committed under `docs/plans/mockups/scenaria-whole-game/`, and the slice links it.

## Models

**Slice 13 uses the models of today:** FLUX.1 dev with its line guide for concepts, FLUX.1 Kontext dev for every edit, BiRefNet for cutouts, SAM 3.1 to find a piece by words, and 4x-UltraSharp to enlarge. They made the trial's eight games and are on the image host already.

**The table below is for the parked Slices 3, 3a and 12.** Licenses were read on Dec 27, 2026. This is a reading, not legal advice. Sizes are the download sizes in GB.

| Job | Set 1, tried first | Set 2, only where set 1 fails |
| --- | --- | --- |
| Concept with a guide, and painting inside a mask | [Z-Image-Turbo](https://github.com/Tongyi-MAI/Z-Image/blob/main/LICENSE) 6.2, its Fun line guide 6.7, text encoder 3.5, VAE 0.3 | [Qwen-Image 2512](https://github.com/QwenLM/Qwen-Image/blob/main/LICENSE) 13.1 with a line guide 3.5 |
| Edit by instruction | [FLUX.2 klein 4B](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/blob/main/LICENSE.md) 7.8, text encoder 3.9, VAE 0.3 | Qwen-Image-Edit-2511 9.9 with a [4-step speed-up](https://github.com/ModelTC/Qwen-Image-Lightning/blob/main/LICENSE) 0.9, and its VAE 0.3. Its text encoder is installed |
| Cutout | [BiRefNet](https://github.com/ZhengPeng7/BiRefNet/blob/main/LICENSE), installed | the same |
| Find a piece by words | [SAM 3.1](https://github.com/facebookresearch/sam3/blob/main/LICENSE), installed | the same |
| Enlarge | [4xNomos2 realplksr](https://openmodeldb.info/models/4x-Nomos2-realplksr-dysample), under 0.1 | [4xNomos8k HAT-L](https://openmodeldb.info/models/4x-Nomos8kHAT-L-otf), 0.2, then a plain enlargement |

- **What runs today.** Every concept comes from FLUX.1 dev. All three ways to split use FLUX.1 Kontext dev, and Combined also uses Qwen-Image-Layered, which is Apache 2.0. [FLUX.1 dev](https://huggingface.co/black-forest-labs/FLUX.1-dev/blob/main/LICENSE.md) and [Kontext dev](https://huggingface.co/black-forest-labs/FLUX.1-Kontext-dev/blob/main/LICENSE.md) have the same license text. It allows personal use and testing outside production. It excludes use for revenue and use that affects a company's end users. So no split runs on allowed models alone today, and Slice 12 changes that. The guide of Slice 2a needs a [line guide for FLUX.1 dev](https://huggingface.co/Shakker-Labs/FLUX.1-dev-ControlNet-Union-Pro-2.0). It has the same license text, and the local app uses it already for redesigns.
- Everything new is Apache 2.0, apart from the enlargers. BiRefNet is MIT, and SAM has its own license that allows commercial use. Some of BiRefNet's training pictures are non-commercial. Its author says that the model may still be used commercially, and others doubt that.
- [FireRed-Image-Edit 1.1](https://github.com/FireRedTeam/FireRed-Image-Edit/blob/main/LICENSE), 9.9 and Apache 2.0, is the second choice for edits in set 2. The compressed models of set 2 need the extension ComfyUI-GGUF on the image host, also Apache 2.0.
- **The trial's enlarger, 4x-UltraSharp, is [non-commercial](https://openmodeldb.info/models/4x-UltraSharp),** so for Slices 3 and 3a it is only the baseline. The two Nomos models are CC-BY-4.0 and need a credit, which goes into `apps/scenaria/README.md` and the list of Slice 11. [Real-ESRGAN x4plus](https://github.com/xinntao/Real-ESRGAN/blob/master/LICENSE) joins only if the license of its weights is confirmed. Its code is BSD. The license texts are read again when Slice 3 wakes, because they can change.

## Not proven yet

| What | Where it is settled | If it fails |
| --- | --- | --- |
| Today's split keeps the look of a picture like the pond. **Yes, once:** one scene kept it, and a separate trial was refused in all three ways | Slice 1, and Slice 2c for how often it works | The live site stops at a step that has no good result. The pieces of Slices 15 to 17 are the answer |
| The check is right about where the reels are bounded | Slice 2b | It only warns, and the user looks |
| The symbols end at the painted edge on pictures that nobody tuned the rule on. Slice 2d met the strict test on 1 of 5 | Slice 2e, on at least five new concepts | The given mask stays with its note, and the reel area is corrected by hand |
| Both pieces at the sides come out whole often enough, also beside a larger opening | Slice 13 | The smaller opening stays, more tries, or one edit that adds the missing piece |
| Named symbols can be painted into a board that was empty, and lifted from it | Slice 13. Painting other symbols over the concept's worked on all 8 boards of the trial | Sheets of large symbols, as in Decision 11 |
| A piece's own shadow and light look right on more games than the trial's | Slice 17 | The drawn shadow |
| The frame comes out thin or can be made thinner. The trial's edit for it worked in 2 of 3 tries | Slice 15 | A thicker frame with smaller symbols, and the warning |
| A piece that touches plants, or lights the ground, leaves a clean background. The trial had a usable try for every piece | Slice 16 | The user marks what was left and gets tries for that place (Slice 16) |
| The hidden part of a piece can be painted so that it fits | Slice 13 | It stays a known limit, and the piece stays in its place |
| Three tries take a time that one can wait for on a 12 GB card. With the trial's models, a game took about 35 pictures and 15 minutes. By rule, with fewer tries, it was 19 to 21 pictures and 15 to 17 minutes | Slice 13 | Fewer tries |
| A margin continues the room without a seam | Slice 13 | A darkened, soft continuation of the room's edge, made by code |
| The trial's enlarger is good enough for faces too | Slice 13 | A plain enlargement, for a face alone or for everything |
| A whole game stays inside the memory limit | Slice 17 | Smaller pictures in the editor, full size only in the copy |
| About ten to fourteen picks for a game are not too many | Slice 31 | Fewer steps that ask, such as only those with a large change |
| An agent turns a short idea into a plan that keeps the rules, and its concepts are usable more often than those from the bare idea. In the trial, 12 of 16 were usable, as often as from texts by hand. The app's own agent, and the bare idea beside it, are not tried yet | Slice 8a for the words, Slice 19 for the pictures | The user fills in the form by hand, with the rules beside each field |

## What can start together

- **At once:** Slices 1, 2a and 9. **After Slice 1:** Slice 2. **After Slice 2a:** Slice 2c. The runner that it needs is merged (#801). **After Slice 2c:** Slice 2b, and then Slice 2e. Slices 1 and 2a both add a setting for the live site. Slices 2a and 2b touch the worker's concepts, and Slices 1, 2 and 2b share pages with Slice 5 of the shared interface. The later one rebases, and the live fix waits for none of them.
- **After the format plan's Slice 2:** Slice 11. **After its Slice 4 as well:** Slice 4. Then Slices 5 and 6 in order, with Slices 7, 8 and 8a beside them. After Slice 6 come the format plan's Slices 9 and 9b and then Slice 6a, beside the main line. Nothing waits for these three. Both lines touch `libs/scenaria/revisions/index.ts`, and the later one rebases.
- **After the shared interface's Slices 3 and 4:** Slice 10. All screens wait for those two as well. They own `apps/scenaria/studio`, and new tests here are new files.
- **After Slices 2e, 7, 9 and 11:** Slice 13, with the models of today. **Parked:** Slices 3, 3a and 12. **The main line** is then Slices 14, 15, 16 and 17. It comes before every slice on logo, symbols, panels and looks.
- **After Slice 17:** Slice 18, and then 19 to 28. Slice 19 also needs Slices 2b and 8a. Two or three can run side by side. Each adds one entry to the scene page and one to the worker's list of steps, and the later one rebases.
- **Last:** Slices 29, 30 and 31.

Every slice merges on green (Decision 14). Each visible slice ends with a report, a preview and steps to try.

## Slices

New tests use made-up scenes, above all the format plan's `whole-game.json`. No private trial record or picture enters the repository.

### Slice 1: Keep the concept on the live site

- **Status:** merged in #778
- **Merge:** on green
- **Risk:** security, data
- **Touches:** `apps/scenaria/api/http.ts`, `apps/scenaria/api/private-dev.ts`, `apps/scenaria/api/concepts.ts`, `apps/scenaria/api/splits.ts`, `apps/scenaria/api/README.md`, `apps/scenaria/worker/creative.ts`, `apps/scenaria/worker/concepts.ts`, `apps/scenaria/worker/build.ts`, `apps/scenaria/worker/build.md`, `apps/scenaria/worker/split-build.ts`, `apps/scenaria/worker/split-repair.ts`, `apps/scenaria/worker/server.ts`, `apps/scenaria/hosted/**`, `libs/scenaria/concepts/**`, `libs/scenaria/splits/**`, `libs/scenaria/provider/README.md`, `apps/scenaria/studio/concept/ConceptReview.tsx`, `apps/scenaria/studio/concept/SplitChoice.tsx`, `apps/scenaria/studio/home/Review.tsx`, `apps/scenaria/studio/live/LiveScene.tsx`, `apps/scenaria/studio/tours/prompt-steps.ts`, `docs/scenaria/design/README.md`, `docs/scenaria/journey-verification.md`, `docs/plans/concept-layers.md`, `apps/scenaria/tests/**`

Build Scene can split the approved concept using the three existing methods. A worker restart can finish review of a scene that was already saved. To pause picture making, follow the full pause procedure and stop the worker.

**The garden pond, on Dec 27, in the local app.** The live switch stayed off.

- **Combined, through the app's worker,** finished a scene with the concept's own frame, garden and lanterns. The grid that the concept was approved with did not fit the frame's opening, so six of 15 cells were mostly hidden. **Fit grid** brought that to none. The stone bases still overlap the lower corners, because nothing bounds this frame at the bottom.
- **A separate trial of the same concept** could not repeat it. From words gave a playable scene that does not look like the concept. Step by step was refused, because the reel area it found was too small. One pass and Combined share their first step, and the model gave them the same nearly blank layer, so this is one failure and not two. The next edit painted a new frame on it, and the app refused that.
- The worker used at most 363,088 KiB, about 355 MiB, of the 1 GB it may use on the live site.

Rules:

- The hosted API and worker have separate opt-ins, `SCENARIA_DEV_SPLIT_CONCEPTS` and `SCENARIA_SPLIT_CONCEPTS`. Both default to off. They grant splitting only.
- Only the account allowed to make pictures gets split methods, split requests and repairs. When the hosted API cannot check models, the interface explains that the worker checks them at build time.
- Confirmation and worker checks prevent a methodless build from repainting the scene when splitting is enabled. The material trial retains its separate-prop workflow.
- The design decisions and hosted development guide describe activation and rollback.

### Slice 2: Start again from a finished concept

- **Status:** merged in #791
- **Merge:** on green
- **Depends on:** Slice 1
- **Risk:** data
- **Touches:** `libs/scenaria/concepts/**`, `libs/scenaria/artwork/**`, `libs/scenaria/contracts/concepts.ts`, `libs/scenaria/projects/index.ts`, `libs/scenaria/queue/index.ts`, `apps/scenaria/api/concepts.ts`, `apps/scenaria/api/http.ts`, `apps/scenaria/api/private-dev.ts`, `apps/scenaria/api/README.md`, `apps/scenaria/studio/concept/**`, `apps/scenaria/studio/home/**`, `apps/scenaria/studio/live/**`, `apps/scenaria/tests/concept-again.test.ts`, `apps/scenaria/tests/browser/concept-again.spec.ts`

**Outcome** A concept that was built from words, such as the pond, can be built again from its own pixels. A built scene cannot do this today. **Changes for members** **New project from this concept,** on the concept page and on a finished scene, which never shows the concept page. It shows only where splitting is on, so on the live site after Slice 1's switch. The old project stays as it is.

- One transaction makes a project in the same account, with a copy of the picture, its prompt and a three-layer plan. The finished concept job that a concept needs is written in today's form, so no older reader meets anything new. No picture is made.
- A repeated request is found before any file is written.

**Verify** The same request twice makes one project and leaves no file behind. A concept of another account is refused. A missing or damaged picture stops it with nothing left behind. Without the split, there is no button and the request is refused. Deleting the old project leaves the new one whole. Backup and recovery pass.

### Slice 2a: Guide each concept with a drawn grid

- **Status:** merged in #809
- **Merge:** on green
- **Risk:** data
- **Touches:** `libs/scenaria/provider/**`, `libs/scenaria/concepts/**`, `libs/scenaria/splits/models.ts`, `apps/scenaria/worker/concepts.ts`, `apps/scenaria/worker/runner.ts`, `apps/scenaria/worker/build.md`, `apps/scenaria/api/**`, `apps/scenaria/tools/local.ts`, `apps/scenaria/hosted/**`, `apps/scenaria/README.md`, `docs/scenaria/design/README.md`, `docs/plans/scenaria-whole-game.md`, `apps/scenaria/tests/**`

**What waits.** Nothing. It needs no real picture and no graphics card. For the live site, the switch stays off until all of these are true: the line guide is on the computer that makes its pictures, its worker is updated, which can be the update of Slice 1, version 3 or 4 has passed in Slice 2c, and the owner has seen that comparison and says yes.

**Changed since.** The owner then chose reels in place of cells (Decision 26). This slice stays as it was built, with its guide of 5 by 3 cells. Slice 2c adds the guide with strips as new versions, and version 2 never becomes a default.

**Outcome** Scenaria can make a concept whose reel area has a clear edge on all four sides (Decision 19). It does so only where a setting turns this on. **Changes for members** None at merge. Version 1 stays the default in the local app and on the live site.

- **A new version of the concept workflow, `flux-concept/v2`.** It is today's FLUX.1 dev with the line guide that `flux-control/v1` uses: the same edge finder and the same guidance of 4, with the line guide at strength 0.45 up to half of the steps, and without the cutout. A concept is 1152 × 672 as today. It needs no permission for redesigns and turns none on.
- **The guide is part of that version,** so a later change to Slice 9 cannot change it. It is flat gray: a dark ground, a lighter frame of 560 × 360 at 296, 150, and in it an opening of 528 × 328 at 312, 166 with 5 by 3 cells and thin dark lines. The app uploads it as it uploads a drawing for a redesign.
- **The version also decides the words that follow the user's text:** "Straight-on landscape slot game illustration. The frame stands in the center with one side piece to its left and one to its right. Keep all three pieces fully within the picture, each freestanding with a visible gap around it and completely separate. Nothing overlaps them or obscures their feet or edges. The two side pieces are small, shorter than the board, each shown whole from top to base, standing on the ground beside the board with open ground between it and the board, never in front of the board and never at the picture edge. The center is a wide flat dark board with exactly 5 columns and 3 rows of straight, evenly spaced cells: five across and three down. Every cell is plain, dark and empty. Leave clear open scenery above the board. No logo, text, letters or numbers anywhere." A job of version 1 keeps today's words and gets no guide, also when it waits or is tried again.
- **The local app has a setting for it, off at merge.** With it on, new concepts there use version 2. Slice 2c turns it on for everyone who runs the local app.
- **The live site has a switch of its own, also off at merge.** Its API writes the version into each new job, and its worker is updated apart from it. An older worker does not know version 2, so without the switch every new concept there would fail after the merge. The order is worker first, then the API. Switched off again, new concepts use version 1. The switch and the order go into `apps/scenaria/hosted/dev/README.md`.
- **It does not change how a split is cut.** Reel area, Step by step and **Fit grid** should work as they are, on reading. In One pass and Combined, the layer model may return the board apart from the frame, and today's code would then put it in the foreground, over the reels. A change for that was begun here and failed its reviews on one made-up case after another. It is parked on a branch of its own, and Slice 2c finds out on real pictures what is needed. While the switches are off, nobody meets this.
- **Known limits.** About one board in three shows no full 5 by 3 lines, or is blank. It is still the right box, and the app draws the reels. Over water, the pieces at the sides are often left out, because they have no ground to stand on. A text that names a building or a machine may get that instead of a board. The user sees it before approving. Slice 2b stops it only when a side has no edge.

**Verify** With a stand-in for the image host: with the setting on, a new job in the local app has version 2 with the guide and the new words, and the artwork's record names both. Without it, a new job has version 1 and today's words, there and in the hosted API. A job of version 1 that waits, runs or is tried again keeps its words and gets no guide. With its own switch on, the hosted API writes version 2. A missing line guide is named by its own name, as missing models of a split are. Today a concept job names none. Neither version turns on a redesign. Backup and recovery, with jobs of both versions. The same pictures from a split give the same layers as before this slice.

### Slice 2b: Check that the reels are bounded

- **Status:** authorized on Dec 27, 2026
- **Merge:** on green
- **Depends on:** Slice 2c
- **Touches:** `apps/scenaria/worker/concepts.ts`, `libs/scenaria/concepts/**`, `apps/scenaria/studio/home/**`, `apps/scenaria/studio/concept/**`, `docs/plans/scenaria-whole-game.md`, `apps/scenaria/tests/reel-edge.test.ts`, `apps/scenaria/tests/browser/**`

**What waits.**

- **Before any work starts:** nothing. Slice 2c has made the guide the default of the local app.
- **For the live site:** the switch of Slice 2a. The check looks only at concepts with the guide, so it needs no switch of its own.

**Outcome** A new concept can be approved only when something bounds its reels on all four sides (Decision 19). **Changes for members** If nothing does, the concept is made again once, and Chat says why. If the second fails too, the job stops with the reason, and the user can start another.

- [The check](#edge-of-the-reel-area) is code in the worker, with no model and no new permission. It takes the opening and the grid as input, so Slice 19 can use it for other grids and for cells with symbols.
- **It is measured first,** against what a person said about each picture: on the pictures of Slice 2c with the guide, on the trial's concepts with this guide, on concepts of the trial and of version 1 that were open, and on three of the trial's without a guide that were bounded. **The set is fixed: 112 bounded pictures and 18 open ones.** Eight more are left out, because they are unclear or show a whole slot machine. For those without the guide, the box where the reels would be was drawn before the check was written, and it is not moved to suit the check. In an open frame it hangs from the top rail, in the shape of the guide's opening. So it does not reach down to a shore or a ledge below. Where there is no frame to read, it is the guide's opening. In a bounded one it is the frame's own opening. The brief of this slice names the place and the checksums of the trial's pictures. The check may refuse at most one bounded picture in twenty, which is 5 of the 112, and it may pass no open one. If it does worse, it only warns. The next thing to try is then the trial's other check, where a model finds the board by its name. It was right on 21 of 21 pictures, but needs one more job for each concept.
- The concept job gets a second step for the second picture. Between the two, the job keeps only a short note: that the first failed, and why. **A picture that failed is not saved.** So nothing is left behind, and no picture with the image host's workflow in it can be read.
- **After the second failure the job is blocked with its reason,** as it is today when no reel area is found. The page then offers **Generate again**. On the page of a project that has concepts already, the reason stands in Chat, and **Explore variations** is the way to try again. Older readers know all of this.
- A small opening is no failure here. Slice 19 measures it.

**Verify** With a stand-in for the image host: bounded, bounded at the second try, and not bounded twice, for a first concept and for a variation. A board bounded by a rail, by a ledge and by its own edge alone passes, also with soft light across it, with painted cells and without. An open frame above a shore fails and names the bottom. A picture that was judged unbounded is made again once and never twice. A worker that stops between the two goes on with the second. Cancel in each step leaves no picture. Concepts and jobs of version 1 are not checked. Today's page and a 390 pixel wide one show the reason. Backup and recovery.

### Slice 2c: Compare the guide with today's way and make it the default

- **Status:** merged in #841
- **Merge:** on green
- **Depends on:** Slice 2a
- **Touches:** `apps/scenaria/tools/**`, `apps/scenaria/api/**`, `apps/scenaria/hosted/**`, `apps/scenaria/worker/concepts.ts`, `apps/scenaria/worker/creative.ts`, `apps/scenaria/worker/layer-provider.ts`, `apps/scenaria/worker/runner.ts`, `apps/scenaria/worker/build.md`, `apps/scenaria/README.md`, `libs/scenaria/queue/**`, `libs/scenaria/provider/**`, `libs/scenaria/concepts/**`, `libs/scenaria/concept-layers/**`, `libs/scenaria/splits/**`, `libs/scenaria/contracts/**`, `apps/scenaria/studio/**`, `docs/scenaria/design/README.md`, `docs/plans/scenaria-whole-game.md`, `apps/scenaria/tests/**`

**Outcome** The owner sees the versions side by side, and if one of the new versions passes, a new concept in the local app has a reel area with a clear edge on all four sides (Decision 19). **Changes for members** If one passes, new concepts in the local app show five tall empty reels. If none does, nothing changes. Finished concepts stay as they are, and so does the live site.

- **The app itself makes the pictures.** A private local Scenaria, with its own database and files, runs with the splits switched on. A short script sends it the concepts and later the splits through its own API, waits, collects the pictures, masks and job records, and writes the page. So the queue, the shared connection to the image host, a restart and recovery are the app's own, and each picture is what a user would get. The runner of Slice 3 is not used here, because it talks to the image host without the app.
- **A job can name its version and its seed,** version 1, 3 or 4 for a concept, and the seed also for a split. Where the API has no such fields, this slice adds them as a small option that only the local app has and that is off by default. The hosted app refuses it. Each picture is kept as it came, with its game, version and seed stored beside it. A failed try is recorded, and the page gives no verdict.
- **Two new versions with reels.** Both have the model and settings of version 2, and a guide of their own: the same ground, frame and opening, and in it five strips from top to bottom with thin dark lines between them, and none between the rows. **They are only candidates:** no setting chooses them before the comparison, and they stay off on the live site. **Version 2 is not compared,** because its guide has cells. Jobs of version 2 stay readable and can be tried again.
- **The reels are empty here.** Today's user writes one free text without symbols, the app draws its own, and a split cannot take painted ones away. Symbols in the concept come with Slice 19. Empty strips are new, since the trial painted symbols on them. With cells, all 30 boards stayed empty when no symbol was named.
- **Version 3, `flux-concept/v3`,** has the words of version 2, with these two sentences in place of its two about the board and its cells: "The center is a wide flat dark reel window holding exactly five tall reel strips side by side, separated only by thin vertical dividers, with no horizontal dividers. Every reel is plain, dark and empty from top to bottom."
- **Version 4, `flux-concept/v4`,** describes three parts. In the trial with cells this layout kept both side pieces more often, and one of its faults was an empty board, which is what is wanted here. Today's user writes one free text, so the pieces have no names in these words, which follow the user's text: "Straight-on landscape slot game illustration. The picture has three parts side by side. In the left part, alone on open ground: one side piece, small, shorter than the board, shown whole from top to base. In the middle part: the frame, around a wide flat dark reel window. In the right part, alone on open ground: the other side piece, small, shorter than the board, shown whole from top to base. Open ground lies between each side piece and the board, and nothing overlaps the three pieces or hides their feet or edges. The reel window holds exactly five tall reel strips side by side, separated only by thin vertical dividers, with no horizontal dividers. Every reel is plain, dark and empty from top to bottom. Leave clear open scenery above the board. No logo, text, letters or numbers anywhere."
- **36 concepts:** three new made-up games, one of them bright, and the pond. For each game, all three versions get the same words from the user and the same three seeds, so the page shows the words and not the luck of a seed. Each game has three seeds of its own, so one unlucky seed does not count against all four. The texts and seeds are written down before the first run. Each text follows [the rules for the text](#words-that-worked), but names no symbols, because the known limits of Slice 2a are not what this tests. One of the new games asks for a small character at one side. The trial has already shown the reel area, so this mostly tests the look, the pieces at the sides and the splits. The words about small side pieces are new here. In the trial they came together with brighter symbols and better-written themes, and usable concepts rose from 28 to 39 of 48, and to 43 after the texts of two games were written again by the rules. How much is due to these words alone is not known, and with empty reels they are untested. The page shows the three versions of a seed beside each other.
- **The 36 concepts are painted, and the planner has judged them** (Dec 27, 2026).

  | Of 12 | Version 1 | Version 3 | Version 4 |
  | --- | --- | --- | --- |
  | Reels bounded on all four sides | 5 | 12 | 12 |
  | Both side pieces whole and clear | 6 | 8 | 8 |
  | Clean board | 6 | 11 | 9 |
  | All three at once | 4 | 7 | 6 |

  **Version 4 is out,** because the scenery showed on three of its boards. **Version 3 passes everything but the look.** Its frames are plain boards in all four games, and those of version 1 are richly carved. Version 1 asks for "a large ornate rectangular frame", version 3 says nothing about the frame, and none of the four texts names one. In the trial, each game named its frame, and the same guide gave rich ones.
- **One extra round, version 5,** `flux-concept/v5`: 12 concepts with the same texts, seeds, model, settings and guide. Its words are those of version 3, with one sentence in place of "The frame stands in the center with one side piece to its left and one to its right.": "An ornate surround, richly carved from one solid material of the scene and with decorated corners, stands in the center with one side piece to its left and one to its right." It is a candidate like version 3 was, and is judged against version 1 by the same rules. There is no further round of words after it.
- **Version 5 passes the planner's count, and is the version taken** (Dec 27, 2026). Of its 12 concepts, all 12 have their reels bounded on all four sides and a clean board. Both side pieces are whole and clear in 6 for sure. In 2 more a side piece touches the frame, but nothing is covered. In the other 4 a side piece is cut off, stands in front of the frame or is fixed to it. The frames are richly carved in all four games. The owner then said yes to it (Decision 32).
- **Nine splits:** one concept of version 5 from each of the three new games goes through all three splits. The concepts run first. If version 5 does not pass what can be counted, version 3 is split instead. Then the planner takes, for each of the three new games, the first seed in order whose concept has its reels bounded on all four sides and both side pieces whole. Nothing else counts, so not the look. A split of a concept without a side piece could not pass and would say nothing about the split. The page says which seeds were passed over and why. In version 5 the first seed of each of the three games fits, so none was passed over. In two of them a side piece touches the frame or stands in front of it, and the carved frames have uneven edges, so they are a hard test for the cutting. A game without such a concept gets no splits. If this happens with the version that is taken, no way can work on all three concepts, and the owner decides. **A split that fails is run once more** on the same concept with a new seed for the split. The script does this by itself when the app refuses a split or a job fails. When a person sees a failure that the app did not, such as a missing side piece or a nearly blank layer, that split is sent once more by hand. If two ways fail on a step that they share, the report says so.
- **The splits run with today's cutting,** and those are the counts. Every picture and mask that a model returned is saved as it came, with its checksum. Then the parked cutting runs on the same saved pictures, without the graphics card, and the page shows both results side by side. Where a later picture from a model depends on the cut, the comparison ends at that point and says so. The report says for each concept version how many of the nine splits worked at the first try, and how many after that one retry, and names each failure's reason. The page shows the concept, every layer, and the layers put back together with the reels.
- **The owner and the planner judge from the page** by [the rule for generation defaults](../../apps/scenaria/AGENTS.md#changing-generation-defaults). For each picture they note four things apart: whether the reels are bounded on all four sides, whether both pieces at the sides are whole and clear, whether the board is clean, and the look, which is ornament, mood, and whether the board fits the scene.
- **A version passes on its 12 concepts** if all of this is true: the reels are bounded in at least 11 of 12 and in more than version 1, both side pieces are whole and clear at least as often as in version 1, at most one board is not clean, and the look is not worse in any game. **A clean board** can be seen as a board, stands out from the scene, and has nothing on its reels: no writing, no marks and no symbols. The lines between the reels need not show. A board that is dim, lost in the scene, has anything on a reel, or has lines between the rows is not clean.
- **One version is then taken,** 3 or 5. If only one passes, it is that one. If both pass, it is the one with more pictures that have a clean board and both side pieces whole and clear, and version 5 if they are even, for its frames. If the version that is taken is not the one that was split, nine splits run on its concepts too, chosen by the same rule and with the same seeds for the splits.
- **A split works** when the app accepts its reel area, no side piece is missing, the board shows behind the symbols and does not cover them, the columns that the app draws lie on the painted strips where those show, and all cells of the grid can be seen, if need be only after **Fit grid** was pressed. The report says where that was needed.
- **First the cutting is settled.** Each failure in the nine splits is put down to the model's picture or to today's cutting. If the cutting caused none, it stays as it is, and the parked change is dropped. If it caused any, in any of the three ways, this slice mends only that, with those parts of the parked change that help there. The saved pictures are the test cases. They stay out of the repository, which gets small made-up pictures with the same fault. Then the saved pictures are put together again. Where a later picture from the model was made from the faulty cut, only the steps from there on run again, with the same seeds, on the graphics card. The counts with today's cutting stay in the report, and the new ones stand beside them.
- **Then the splits must be good enough:** with the cutting as it is then, at least one of the three ways works on all three concepts, at the latest with the retry. If none does, no default changes, and the owner decides.
- **No default changes before the owner has judged the pictures.** If neither version passes, the slice ends there: version 1 stays the default, the results go into this plan, and there is no further round of words in this slice after version 5. The setting of Slice 2a and the live site's switch are then taken out with their instructions, so nothing can make new concepts of version 2.
- **The default is one small change** after that answer. The setting of Slice 2a can still choose version 1. From then on, that setting and the live site's switch bring the version that was taken, and nothing makes new concepts of version 2. The live switch stays off, and the live worker must know the taken version before it is turned on. `apps/scenaria/hosted/dev/README.md` says so.

#### Results of the splits, Dec 28, 2026

The nine splits ran on version 5, one concept from each of the three new games in all three ways. A failed split ran once more.

| Nine splits that worked | First try | With the one retry |
| --- | --- | --- |
| Before the fix | 3 | 3 |
| After the fix | 6 | 8 |

- **Before the fix only Step by step worked.** The app did not recognize a board divided by painted lines. It now does, and refuses gaps between painted strips (#817).
- **Step by step and Combined worked on all three concepts at the first try.** So the cutting is good enough to take a default.
- **One pass worked on none at the first try and on two after the retry.** In the desert game the left vase stayed in the scenery both times. In the other two games a side piece stayed on the frame at the first try.
- **Combined has faults that do not stop a split from working:** an extra urn of the meadow concept stays on the frame, a faint second copy of the desert jar shows in the scenery, and a patch shaped like the can stays on the snow game's frame.
- **The parked cutting is not used.** On the same saved pictures it lost the left side piece in all three games.
- All cells show at rest with the measured grid. The side pieces were checked apart, because a whole picture can hide a piece stuck to the frame or scenery.

**What follows in the local app** (the owner's yes: Decision 32):

- A new concept has version 5 without a setting, also from **Explore variations**. `SCENARIA_GUIDED_CONCEPTS=0` chooses version 1.
- For a version 5 concept, **Step by step** is chosen first, and **One pass** says "May leave a side piece in the scenery or on the frame." Combined has no warning. All three ways can be chosen. Each concept goes by its own version.
- **Split again** starts with the way of the split in use, as before.
- Older concepts, stored jobs and the hosted app behave as before. No stored scene or format changed.
- **Not done here:** the live site's switch still brings version 2. It is off, and it must bring version 5 before it is turned on.

**Verify** With a stand-in that answers as the real host does: a full run of the script, a failed try, and a stop of the script and of the app half way, after which only what is not done runs again and nothing runs twice. The hosted app refuses a job that names its version or its seed. Each picture's stored game, version and seed match the request that made it. A job of version 2, 3 or 4 that waits, runs or is tried again keeps its words and its guide, also through backup and recovery. If a version is taken, a new job in the local app then has it without a setting, and the hosted API still writes version 1. The splits that count as working meet the rule above. The parked cutting gets exactly the saved pictures, by their checksums. A change to the cutting leaves every split alone that worked before it. The page is shown to the owner without private pictures in the repository. The report says where the pictures are and gives their checksums, for Slice 2b.

### Slice 2d: End the symbols at the frame's painted edge

- **Status:** superseded by [Slice 2e](#slice-2e-make-the-painted-edge-hold-on-new-pictures)
- **Merge:** on green
- **Depends on:** Slice 2c, Slice 9
- **Touches:** `libs/scenaria/reel-art/**`, `libs/scenaria/concept-layers/**`, `libs/scenaria/splits/**`, `libs/scenaria/scene/fit-grid.ts`, `apps/scenaria/worker/split-build.ts`, `docs/scenaria/design/README.md`, `docs/plans/scenaria-whole-game.md`, `apps/scenaria/tests/**`

**This slice was built and tested, but not merged** (Dec 28, 2026). Slice 2e takes over its code and everything that is written here, except where it says otherwise.

- **The strict bar is not met on unseen pictures: 1 of 5 passes.** Three improve but miss it, and one keeps its given mask with a note. The three splits that the rule was made on pass on all four sides, and so do five of the six other splits of the same concepts. The sixth keeps its given mask.
- **The first condition for a merge,** written before the numbers were seen: "no picture of all those tested is worse than before on any edge or in cut symbols". **8 of 14 meet it.** The other six have new gaps, from one place on a side to 19.
- **The second condition,** written after the numbers were seen: no side runs over the frame more than before. A gap may grow only where the side still ends within 2 pixels along 95% of its length, with both kinds of error added together, or where no gap is deeper than 5 pixels. No symbol is cut at rest, no loose piece is new, and there is no error in a spin. **12 of 14 meet it.** The other two miss only in corners, with a gap in up to 4 places of 17, but more than 20 pixels deep.
- On all 14, no symbol is cut at rest and a spin has no error. Small loose pieces are removed from two masks.

**Outcome** In a new split, symbols pass under the frame's painted inner lip and end where it ends ([the rules and the check](#where-the-symbols-end), Decision 33). **Changes for members** In the local app, symbols no longer run over the frame's edge in new scenes. Stored scenes stay as they are, and **Split again** gives them the new edge. On the live site nothing changes, because its split is off.

- **The cause.** A model marks the reel area by painting it in one flat color. That area often reaches over the lip. The code then gives all of it to the layer behind the symbols and cuts it out of the frame. In the three splits of Slice 2c that worked with Step by step, symbols covered a lip of about 5 to 10 pixels on all sides in the meadow game and 3 to 6 in the snow game. The desert game was right. This was measured in a trial by hand, at 1152 × 672.
- **The repair is one step in code, without a model,** after the reel area was accepted and before `assembleLayers` makes the layers. It finds the plain board in the picture with its reels (`bare`), starting inside each strip. It keeps clear dividers in front and joins the strips across faint ones. It then grows to the nearest clear edge of color and stops there. The result is the reel mask.
- **The frame gets the whole band that the mask gives up,** with the concept's own pixels. Today's `assemblyInput` would give it only the first 5 pixels, and the lip can be wider. A correction by hand already does this along the rail (`repair.ts`), so both use the same function. It takes nothing from past the outside of the frame. That the mask wins over the frame stays as it is, because the two now meet at the right place.
- **It was tried by hand on the three saved splits,** before this slice was written. The lip came back whole in the meadow and snow games, and the area became 7.2% and 4.3% smaller. In the desert game it changed by 0.4%. Up to 1 pixel of dark board stayed along the sides, and up to about 8 in two corners of the meadow game.
- **It only ever makes the area smaller.** If it finds no plain board, would take away more than 12% of the area at its outer edge, not counting clear dividers, or would cut a strip in two, the given mask stays. The scene is still built, and the job reports a note, on a first build and on **Split again**: symbols may cover the frame's inner edge, and the reel area can be corrected by hand. No stored form changes.
- **The grid is checked against the new mask,** with today's check at rest and in the middle of a spin. Where it does not fit, the opening is placed inside the new mask. Today a side of the grid may lie outside the mask for three tenths of its length. That stays allowed for an uneven edge, but in a new split and after **Fit grid** not where it cuts a symbol at rest. The check that runs when a stored scene is opened stays as it is, so no old scene suddenly shows a warning.
- It works for all three ways to split, because they share this step. Where no frame could be separated, the lip is part of the background, and the mask still ends at it. A correction by hand in Studio is kept as it was painted.
- **The finder and the four measures are functions of their own,** beside Slice 9's, because Slice 13 uses both.

**Verify** Made-up pictures with a known inner edge: a plain lip, a carved one with a part that juts into the board, two colored lines side by side, a dark shadow inside the lip, a round corner, lines between the reels and none, a lip nearly as dark as the board, and one that is right already. All four measures hold for each, or the given mask stays with its note. The brief says beforehand for which picture that may be: only the one with a lip nearly as dark as the board. Each test fails with the code of today, except for the one that is right already. The spin test compares the browser's drawing and the worker's at rest, at half a cell and at one position more, and covers the other steps in one of the two. The three saved splits, whose places and checksums are in the brief: before the rule is written, someone else marks the inner edge of each frame at four times the size. The four measures hold against it. At rest, each picture differs from its concept no more than before. The other splits of Slice 2c that worked still work. The report shows each corner and side at four times the size, before and after, and the pictures stay out of the repository. A split with no separate frame, one with no separate board, and a frame with a thin rail or open at the bottom. After the repair, a correction by hand that opens the frame is still noticed. A stored scene, **Split again**, undo, backup and recovery behave as before.

### Slice 2e: Make the painted edge hold on new pictures

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 2b, Slice 2c, Slice 9
- **Touches:** `libs/scenaria/reel-art/**`, `libs/scenaria/concept-layers/**`, `libs/scenaria/splits/**`, `libs/scenaria/scene/fit-grid.ts`, `apps/scenaria/worker/split-build.ts`, `docs/scenaria/design/README.md`, `docs/plans/scenaria-whole-game.md`, `apps/scenaria/tests/**`

**Outcome** In a new split, symbols pass under the frame's painted inner lip and end where it ends, also on concepts that nobody tuned the rule on ([the rules and the check](#where-the-symbols-end), Decision 33). **Changes for members** In the local app, symbols no longer run over the frame's edge in new scenes, or the job says that they may. Stored scenes stay as they are, and **Split again** gives them the new edge. On the live site nothing changes.

- **It starts from the unmerged branch of Slice 2d,** and both go in as one pull request, before Slice 13, which builds on the finder. Everything that [Slice 2d](#slice-2d-end-the-symbols-at-the-frames-painted-edge) says holds here too, except where this slice says otherwise.
- **Two faults, mended in this order,** and the corners after them. The first is where the search starts: the given mask can hold most of the frame, and then the finder stops at the wrong edge, or finds no whole strips and gives up. The second is the sides: nothing stops the finder when it leaks past a soft edge, over a side post or a molding.
- **First comes a comparison, before any code in the app changes.** The trial's rule works from the inside out: it spreads over flat paint, stops at a painted edge, lowers its limit when it leaks, and treats dividers apart. It, the finder of Slice 2d and both together run on the same development results, and the four measures of Slice 2d judge them all, with the corrections to the judge below. The trial's own numbers do not count, because they measure something else.
- **A first look was taken for this plan,** on eight development frames and with the measure for the sides only. It counts for nothing, but shows what to expect.

  | Frames that meet the strict test on all four sides | Slice 2d | The trial's rule | The trial's rule, kept inside the given mask |
  | --- | --- | --- | --- |
  | Three made for Slice 2c, from the app's own mask | 3 | 1 | 2 |
  | Five from the trial, from a mask that holds part of the frame | 1 | 1 | 2 |
  | The same five, from the trial's own starting box | not run | 2 | not run |

  From its own starting box, the trial's rule failed on no side by running over the frame, only by gaps. From the given masks it leaked on four of the eight frames, on two of them on all four sides, and one of those masks had been right. **So the start matters at least as much as the rule, the result must stay inside the given mask, and the trial's rule is not safer by itself.**
- **The starting box.** The worker gives the finder the guide's opening where the concept was made on a guide, and otherwise the box around the given mask. This is the rough box. The search begins at many places inside each column of it, away from its rim and from where dividers would be, so that one stain or lamp spoils no column. From there it spreads over flat paint inside the given mask. Flat means little change from one pixel to the next, not one color, so a soft glow stays part of the board. The limit gets stricter until the area stays within a small margin around the guide or, without a guide, no longer leaks over a painted edge to the rim of the rough box, and still covers the inside of every column. A side where the given mask already stops at the painted edge is no leak. Holes from stains and lamps do not count. The box around that area is the starting box. If no limit gives one, the given mask stays with its note.
- **The 12% limit of Slice 2d is replaced,** because where the mask is most wrong, the right result takes away more than that. **The result is judged by where it ends, and not by how much it takes away.** It reaches into every cell of the rough box, divided by the grid's rows and columns, is one piece or one strip for each column, and each of its four sides ends at a clear painted edge, or at most 5 pixels before it, along nearly its whole length. It never ends beyond that edge. **Those 5 pixels belong to the app's own check only,** which decides between the result and the given mask: a result that ends a little early is better than a mask that lies on the frame. The four measures do not call such a side right. A whole side that ends 4 pixels early still fails them. Apart from those 5 pixels, what it gives up lies beyond a painted edge, as a band along the rim or a clear divider, and is never flat board. With the grid fitted to it, no symbol is cut at rest. How wide that band may be, and the other numbers, are settled on the development results and frozen with the rule before the new pictures are made.
- **Why not a share of the area:** this plan first asked for nearly all of the area that gave the starting box, and the brief set 95%. The first comparison refused right results with it, on three of the eight frames, because the area itself lay partly on the frame. A test like that keeps a wrong mask exactly where the start is wrong. A new brief replaces that number before the next comparison. The margin around the guide and the limit for corners stay.
- **Then one way is chosen.** There are five, the simplest first:
  - the finder of Slice 2d from the mended start;
  - the trial's rule from the mended start;
  - the finder of Slice 2d from its own start, and from the mended start only where it gives up;
  - both rules together from the mended start, where only what both leave open is opening. That common area passes the same tests. If it fails them or cannot be made, and exactly one of the two rules passes them by itself, that rule's result is used. Otherwise the given mask stays with its note;
  - the trial's whole chain: the reels' window, then its rule, then its three repairs, which close a divider over its whole height, make each strip's top edge level and take a strip's place and width from most of its rows. Until now only its rule was compared, from other starts and without the repairs.

  They run on all 14 development results, and the counts are also given once for each of the eight frames. **A way that cuts a symbol at rest or has an error in a spin is out.** Among the others, the first of these that differs decides:
  1. more sides that end right, which means within the limits for running over and for a gap; the sides of a kept mask count as not right, and a way that is at most one side behind the best counts as even with it;
  2. fewer sides that run over the frame without a note;
  3. more results that meet all four measures;
  4. less depth over the frame, added up over all sides, those of a kept mask included;
  5. fewer corners that run over by more than the limit.

  If all are even, the one that stands first in the list stays. What is not chosen is deleted. The chosen way may then be improved on the development results. **No new picture is made before at least four of the five frames from the trial meet all four measures, and the fifth does not run over the frame without a note.** If no way gets there after an honest try, the work stops, and the coordinator decides on the numbers whether the round on new pictures runs all the same. These five were painted on the same guide that the app draws, but in the first three comparisons the finder was not told so and started from the given masks. With the guide's opening they are about as hard as a new concept from the app, so a miss on them says a lot about new pictures. The other three frames were used to build the finder, so nine good results on them say little about a new game.
- **The trial's whole chain competes on equal terms.** It runs fresh from what a split in the app has, and never from a window or an opening that the trial saved. **The opening of the guide that the concept was made with is its window.** So it needs no step of its own to find the reels' window. On the five frames that step gave the same result four times and a worse one once. Scenaria draws that guide itself, so the opening is known for every such concept and needs no graphics card. The opening comes to the finder together with the concept, and is never a fixed number inside it. All the other ways get the same start when they are measured again. The given mask cannot stand in for it, because where that mask is most wrong the window is wrong as well. Only for a concept without a guide does the chain find the window by itself, from the box around the given mask, and one test covers that case. If it finds none, the given mask stays with its note. It never looks for the window by comparing painted symbols with emptied reels, because today's concepts have no symbols. The chain needs no outline of the whole board: the trial used one only afterwards, to cut out its picture of the frame. In the app the frame stays the layer that the split made, and where the split found none, that does not change. Its code and settings are the same for every picture and have a checksum before the first measuring. Nothing in it is taken from the marked edges: an opening that was repaired with numbers from them does not count. Its result stays inside the given mask, passes the same tests and is measured with the same fitted grid as the others. So that the repairs alone do not decide, the best of the other four is also counted once with the same three repairs, and that count is the one that is compared with the chain. It starts on the five frames of the trial, and is chosen only after it ran on all 14 results.
- **Why this order:** at first, fewer sides over the frame without a note came first. It was changed after the first comparison had been seen, on development results only. But a kept mask has a note, so a rule that gave up more often won, although the player still sees a symbol over the frame. The note helps whoever makes the scene, and so it comes second. A rule that gets three sides right and one wrong also stays ahead of one that gives up there, because then all four can be wrong. A single side of difference is less than one picture tells, so it does not outweigh sides that run over unseen. In the count on new pictures nothing changes: one side over the frame without a note makes the round a miss.
- **Why one rule may count alone:** the plan first kept the given mask whenever one of the two gave up, for fear that the other runs over the frame unseen. In the second comparison, wherever one rule failed, the new tests refused the other one when it was wrong, and on one frame they let through a result that is right on all four sides. **The risk stays:** on frames where both rules passed the tests, each of them alone still ran over a side unseen, and only the common area was right there. On the 14 development results that gives 46 sides right, none over the frame without a note and 11 results that meet all four measures. The finder of Slice 2d from the mended start has 43, 1 and 10. This way was named after its numbers had been seen, so only the round on new pictures can prove it.
- **For each result that keeps the given mask,** the report also says which test refused the new one, and what the refused one would have measured. If it was right, the test is wrong and is mended before the choice.
- **Strips and corners come last,** where the chosen way does not settle them already. A clear divider is closed over its whole height, so a lamp's glow opens no notch in it. A strip's place and width come from most of its rows, not from its outermost pixel, so that a reel's symbols stand in its middle. On a straight frame a strip's upper and lower edges are level, but an arched or stepped one keeps its shape. The two pictures whose corners got a gap with Slice 2d are test cases for this.
- **What Slice 2d settled stays:** the result lies inside the given mask, the frame gets the band that is given up, a piece that is not joined to a reel is dropped, clear dividers stand in front, the grid is checked against the new mask, and a correction by hand is kept.
- **A symbol over the frame looks broken, and one that ends a little early does not.** So every development result is compared both with the mask of today and with the result of Slice 2d. No side or corner runs over the frame by more than 2 pixels in more places than before, or deeper than before where it is more than 2 pixels. A gap may grow only where the side still meets its limit, or where no gap is deeper than 5 pixels. No symbol is cut at rest, no loose piece is new, and there is no error in a spin. **A corner is counted apart, and a gap there, meaning board inside the marked corner that the mask closed off, is allowed up to 5 pixels and only if it cuts no symbol at rest.** While a reel spins, a corner may cut a symbol by those 5 pixels. That is a deliberate change: at first no step of a spin was allowed to be cut there. The report shows every such corner. The first form of this rule was fixed before the slice began, and the 5 pixels came with the third comparison.
- **Depth is measured straight out from the marked side,** without the corners and the clear dividers.
- **A gap is the distance from the marked edge to the edge of the nearest open pixel inside the marked opening,** dividers left out. It counts when it is more than 2.5 pixels, which is where the measure looked before, and still along at most 5% of a side. At first it was measured only straight inward. Then, where a strip's side lay 1 or 2 pixels inside its mark, the ends of its upper and lower edge counted as deep gaps, and a clean result failed. How far a symbol runs over the frame is measured as before. **No part of the marked opening may be closed more than 5 pixels away from every marked edge,** those of the dividers included. A narrow notch, a block beside a divider or a closed bar can hide from the other measures and would still cut a symbol that spins past.
- **Each divider's width is measured as well,** because the distance to the nearest open pixel can miss a divider that is closed too wide. Along 95% of its height it covers at most 3 pixels more board on each side than its mark. More than that is a gap and is reported for that divider. Rows within 2.5 pixels of the marked upper or lower edge do not count as too wide.
- **In the judge, only a corner may have a gap of up to 5 pixels, and only if it cuts no symbol at rest.** A missing pixel belongs to a corner only within 5 pixels of the marked one, and otherwise to its side.
- **The judge was first changed after results had been seen** in the third comparison, on development pictures only. Its tests are written before anything is scored again, and someone from another provider checks it first. They include made-up failures: a whole side 4 pixels early, one divider that is too wide, a narrow notch, a block beside a divider, a closed bar without a marked divider, a corner that is 6 pixels short, and a side 3 pixels over the frame. Then all ways and all 14 results are scored again alike. It also judges the finder of Slice 2d in the round on new pictures, and is frozen with the rule. The report gives the old count beside the new one.
- **What the third comparison showed:** on the five frames from the trial, the other ways leave 8 to 12 of the 20 sides over the frame, kept masks included. They all started from the given masks. In a check afterwards, with the guide's opening as its window and without a refusal for an early end, the trial's whole chain left none. Four frames then met the limits on all four sides. The fifth ends up to 7 pixels early along 8% of its top. Corners, spins and the nine other results were not part of that check, so it proves nothing yet.
- **So the candidate is the chain** where its result passes the tests, otherwise both rules together, and otherwise the given mask with its note. It is measured against the five ways above in the same order, as the sixth and last of them, and like the chain against the best of the first four with the repairs. Both rules together stay in it only if they decide at least one of the 14 results after the repairs. Otherwise that part is deleted. A window whose side bulges out, or that has lost its dividers, is refused by a general rule that looks at the picture alone.
- **What that round showed:** the candidate met all four measures on one of the five frames, and on 4 of all 14 results. 47 of the 56 sides ended right, and none ran over the frame without a note. Two causes were found, and neither is the rule for the edge. The grid did not stand on the reels, so two masks that were nearly perfect were refused for two symbols that stuck out by 1 or 2 pixels. And any open pixel on a marked divider failed a picture. Moving a short side out to the painted edge was tried too. It made no further result pass, so it is taken out.
- **The grid stands on the reels.** Today five equal cells reach from the outer edge of the first strip to the outer edge of the last. The strips are narrower than their spacing, so the first and the last reel stand about 5 pixels off their middle. The strips are counted along the middle of the fitted height. When there are exactly as many clear ones as the grid has columns, and each of their middles lies within 2 pixels of one even spacing, fitted by least squares, the grid is centered on them. Its left and right side are the center plus and minus half of all columns at that spacing, each rounded to a whole pixel. Its rows stay as they are fitted today. If it would reach past the picture, cut a symbol at rest or fail today's checks, today's fit stays as a whole. It may reach a few pixels past the outer strips, where the mask hides it. This holds in a new split and after **Fit grid**, also where the grid that is already there would pass. No saved scene moves by itself. A game that is made from finished pictures already asks for each column within 2 pixels of its strip's middle.
- **An open divider is judged by what a player sees.** It fails where a symbol covers any part of it, at rest or anywhere that the symbol passes in a spin. It also fails where today's mask or that of Slice 2d closed it more than 2 pixels inside its edge and the new one leaves it open. Only a divider with two clear painted edges is marked as one, so symbols may still pass over a faint line. A divider that fails fails the picture, and a symbol over it without a note counts like a side that runs over the frame without a note. For every other open divider the report gives its width, and the distance to the nearest symbol pixel at rest and over the spin.
- **A known limit:** that is measured with the symbols that the scene has at that time. On one development frame the dividers are clear bars that stay open, and the box around the nearest symbol is about 1 pixel away, so a larger symbol would cover them. The app cannot notice that, because only the marks know where an open divider is. The documentation says so.
- **The judge has now changed twice after results had been seen.** This was the last time. The new rule for dividers gets tests with made-up failures and a check by someone from another provider first, as before. Then the same rules for the edge run once more on the same 14 results, with the centered grid and the final judge. After that only new pictures count. The bar stays: four of the five frames, on the fifth no side over the frame without a note, and none of the nine other results worse than with Slice 2d. Then the rule is frozen and the round on new pictures starts. If the bar is not met, the work stops and the coordinator decides.
- **The development pictures** are all 14 results that Slice 2d was tested on, which are eight different frames, and everything else that was seen while the rule was made. They can show that something got worse. They never count as proof again.
- **Only new pictures count:** at least five concepts of five new games, made in the local app with its normal settings and split with Step by step, so that the start is the one a user gets. They include a carved frame, a dark one, one with clear dividers, one with faint ones and one with lamps or painted light. How many games, their texts and the seeds for concepts and splits are written down first. For each game, the first seed whose concept passes the check of Slice 2b, shows what it was chosen for, and has its split accepted is taken. The look is judged before the split. The report names each seed passed over and why.
- **The order is fixed.** The rule is frozen with its checksum. Then the pictures are made. Someone who did not build the rule and has not seen its results marks each inner edge at four times the size, and says where the mark is uncertain. Then the rule and the finder of Slice 2d each run once, and that is the count. No picture is added or taken out afterwards.
- **The slice is finished when** at least four of the five meet all four measures, or 80% rounded up if there are more. Each of the others keeps the given mask with its note, or only ends early, by at most 5 pixels. None of the pictures has a symbol cut at rest, a new loose piece or an error in a spin. Where the new mask is used, no gap in a corner is deeper than 5 pixels or cuts a symbol at rest, and no corner runs over the frame by more than the limit that the brief gives for corners before the run. One side that fails by running over the frame without a note makes the round a miss, and so does a finder of Slice 2d that passes on more of them. After a miss, the numbers are recorded, those pictures join the development set, and one more round with at least five new concepts may follow. If that one misses too, nothing merges by itself: the coordinator decides whether the better rule goes in with its limits written down.
- **What the report gives** for each side of each picture, before, with Slice 2d and now: how many places run over, how many have a gap, both together, how deep each goes at most, and how much lies where the mark is uncertain. An uncertain mark excuses nothing. The limit of 5% holds for each kind apart, as in Slice 2d. A side that fails only when both are added is named.
- The new concepts and splits need the graphics card for a short time, which the coordinator gives. Building and comparing need none, and nothing costs money.

**Verify** The made-up pictures of Slice 2d, and new ones: a given mask that holds the board and most of the frame, one that holds the board and a side post, a soft edge between the board and a molding, a lamp's glow that reaches the upper lip, a stain on the board, a given mask that is open across two clear dividers, an arched top, and a board without any edge on one side, where the given mask stays with its note. The first three fail with the code of Slice 2d. The comparison, the development results and the count on new pictures meet the rules above, and a second person checks the counts from the saved masks. The report shows every side and corner at four times the size, and names the checksums of the rule, the marks and the pictures. The pictures stay out of the repository. All checks under Slice 2d hold as well, and a stored scene, **Split again**, a correction by hand, undo, backup and recovery behave as written there.

### Slice 3: Test the models that may be used

- **Status:** proposed
- **Merge:** on green
- **Touches:** `apps/scenaria/tools/**`, `apps/scenaria/tests/**`, `docs/plans/scenaria-whole-game.md`

**Parked on Dec 27, 2026** (Decision 28). It was released before and needs a new word from the owner. Its runner is merged (#801) and stays, because Slice 2c uses it. Nothing is downloaded, and nothing else in this plan waits for it except Slices 3a and 12. **What wakes it:**

- The owner wants to sell a game or earn money with one.
- Someone other than the owner is to make pictures on the live site.
- Today's models fail at a step that another model may do better.

The models and their licenses are then read again, because both change fast. The text below stays as the starting point.

**Outcome** The owner sees on one page whether models with a fitting license can do the four edits of today's splits, for Slice 12. **Changes for members** None.

- **The four edits:** mark the reel area, remove the objects in front, remove the frame, and fill what a layer hides. The words, inputs and masks come from the app's own functions, called with each case's own values. None of these edits asks a model for a grid.
- **Four cases:** the garden pond's approved concept and three concepts of made-up games, one dark and realistic with a window for each cell, one a cartoon with a large grid, and one in between with 5 columns. They are finished pictures, chosen and noted with their checksums before the first run. This list makes no concept.
- **Today's models first, then set 1,** with the same three seeds. Set 2 is not part of it. A try that fails is recorded with its reason, and the run goes on. A step whose input failed is recorded as skipped.
- **The tool runs a fixed list of jobs.** The list of this slice is the four edits. Slice 2c does not use this tool, because the app itself makes its pictures.
- **The page shows and does not judge.** For each try it shows the concept, the exact input, the result, and today's result beside it. It gives the numbers that can be measured: change outside the mask, how far the pieces put back differ from the concept where the app's masks allow it, seconds, and peak memory. For everything else it says "not measured".
- **The owner and the planner judge from the page** and apply these pass marks by hand. Each edit has at least one usable try of three in every case, and not more than one usable try fewer than today's models over all cases. Pieces put back differ from the concept by at most 3.1 of 255, where that was measured. Nothing runs out of memory. Each emptied background is judged by itself, because a small difference says nothing about what was painted behind a piece. What counts as usable is written down before the first run. This follows [the rule for changing generation defaults](../../apps/scenaria/AGENTS.md#changing-generation-defaults).
- **The pond's frame is open at the bottom,** so there is no right lower edge to compare with. Its opening also lies close to the highest place that today's reel area accepts. If the app refuses a try only for that place, this counts neither for nor against the model, for today's models and for set 1.
- **If set 1 fails an edit,** the owner decides whether set 2 is downloaded and tried for that edit. The result may mix both. If no model passes, that edit waits, and the owner chooses between a later round with newer models and today's models for games that are not sold. Painting pieces from words is no answer (Decision 18), and a paid license is not proposed.

**Verify** The model check reads the real image host, starts nothing there, finds today's models and names only the missing files of set 1. With a stand-in that answers as the real host does: a full run, a failed try, a skipped step, and a run that stops half way and repeats only what is not done. The tool downloads nothing. No request in the case with the large grid asks for 5 by 3. A number that cannot be measured is shown as "not measured", never as passed. The measures give known answers on made-up pictures.

### Slice 3a: Test the models for a whole game

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 3
- **Touches:** `apps/scenaria/tools/**`, `apps/scenaria/tests/**`, `docs/plans/scenaria-whole-game.md`

**Parked on Dec 27, 2026,** together with Slice 3 and woken by the same things. Slice 13 answers the questions that a whole game cannot wait for, with today's models.

**Outcome** The owner sees on one page whether these models can do every other step of a whole game, for Slice 13. **Changes for members** None.

- It uses the runner and the page of Slice 3 and keeps its rules: three seeds, the baseline first, then set 1, no verdict by the tool, and the pass marks applied by hand. The baseline is the trial's models. The four cases are the pond and three new made-up games like those of Slice 3.
- **The steps,** with [the trial's words](#words-that-worked) first: a concept on a guide with named symbols, once with the starting opening and once with [the larger one](#reels), once with the words for three parts, and once with a board lit from inside, where only the symbols are removed, the lit backs stay behind the reels, and the symbols are lifted, a missing piece added, finding and cutting each piece, the reels with their frame cut by the background remover, thinner bars, emptying behind a host and behind the frame, symbols out of the frame, the hidden part of a piece, the margin, symbols lifted from the enlarged concept, other kinds painted into its board and lifted, the first six kinds painted into the board after it was emptied, with words of its own, a sheet of six that starts from the concept's own symbols and shows the same kinds, the frame in another material, a logo, one piece in the bonus light, the whole concept in the bonus light, the concept without its symbols in the bonus light, a bonus background, an upright background, supports under the reels there, and enlarging a full background and the pieces.
- **Code then takes each piece's shadow and light from the concept,** once with each set's emptied background. The page shows the piece in place and moved a little. **The pond** has no grid, no symbols and nothing that bounds the reels at the bottom. So it runs only finding, cutting, emptying, taking shadow and light, the hidden feet, margin and enlarging. It is hard on purpose: plants touch the lanterns, and their light lies on stone and water.
- **Lifted and sheet symbols of the same kind stand side by side,** in the finished scene and at the size of the game. The page names no better way, because it depends on the game (Decision 22).
- **More numbers, where they can be measured:** distance of the grid from the guide, size of the opening, open share, and how clearly the symbols stand out from their cells. The last one is new and stands on this page only. If it agrees with what people say about these pictures, a later change can bring it into the app.
- **A person also judges** the seams of the margin, whether the concept's pieces stand clear, faces after enlarging, and [the edge of the reel area](#edge-of-the-reel-area). If the check of Slice 2b exists, it runs on every concept of the three new games, and the page shows its answer beside the person's. If not, Slice 2b runs it on these pictures later. The logo's spelling is reported and is no pass mark (Decision 5).
- **A usable concept** has every window edge within 8 pixels of the guide, windows open to 80% by 75%, and a clear edge on all four sides of the reels. Whether both pieces at the sides are whole and clear is counted apart, for both openings. The larger opening becomes the start only if its count is as good. What else counts as usable is written down before the first run.

**Verify** As in Slice 3, for every step here. A grid of 6 by 5 is asked for as 6 by 5, and the two openings at their own sizes.

### Slice 4: Edit both layouts and looks

- **Status:** merged in #794
- **Merge:** on green
- **Depends on:** shared-scene-format/2, shared-scene-format/4
- **Risk:** data, shared protocol
- **Touches:** `libs/scenaria/contracts/scene.ts`, `libs/scenaria/scene/**`, `libs/scenaria/revisions/**`, `apps/scenaria/api/**`, `apps/scenaria/hosted/dev/server.ts`, `apps/scenaria/worker/server.ts`, `apps/scenaria/worker/creative.ts`, `apps/scenaria/tools/local.ts`, `docs/scenaria/design/README.md`, `apps/scenaria/tests/whole-game-layouts.test.ts`, `apps/scenaria/tests/whole-game-format.test.ts`, `apps/scenaria/tests/whole-game-storage.test.ts`, `apps/scenaria/tests/whole-game-edits.test.ts`

**Outcome** The server can place pieces in each layout, and add, change and remove an upright layout and a look. **Changes for members** None. The new edits are refused until `wholeGame` is on.

- **The `wholeGame` setting** in `apps/scenaria/api/settings.ts`, read by the packaged API, the hosted API and the worker. The first two refuse to start with it. Restore and the worker's list of steps respect it.
- **A start file for the owner's local Scenaria,** `apps/scenaria/tools/local.ts`: API, worker and editor with a lasting database. Today only the preview scripts of the tests start a local app with the local permissions.
- An optional layout on moving, resizing, showing and opacity. Without it, an edit is stored and undone byte for byte as today. A tint has no layout, so `AdjustEffect` with a tint and a layout is refused. A move in one layout never conflicts with a move in the other.
- New edits set or remove the upright layout, or a look, with their pictures. Undo and restore carry the whole records.

**Verify** Each edit is applied, undone, redone, rebased and restored, on a scene with and without the part. Removing the upright layout and undoing it brings back every place and picture. A locked piece refuses in both layouts. With the setting off, each edit and a restore of such a version is refused. An old receipt still passes recovery.

### Slice 5: Edit symbols, windows and overlay

- **Status:** merged in #804
- **Merge:** on green
- **Depends on:** Slice 4
- **Risk:** data, shared protocol
- **Touches:** `libs/scenaria/scene/**`, `libs/scenaria/revisions/**`, `apps/scenaria/api/revisions.ts`, `apps/scenaria/studio/scene/revisions.ts`, `apps/scenaria/tests/whole-game-reels.test.ts`, `apps/scenaria/tests/whole-game-layouts.test.ts`, `apps/scenaria/tests/whole-game-storage.test.ts`

**Outcome** The server can change everything about the reels, and all new edits share one rule for undo. **Changes for members** None, as in Slice 4.

- Edits for the list of symbols with the grid at rest and the sizes, and for windows with their overlay. A symbol's new picture must bring its shadow and its pictures in looks, or name each as cleared. An edit that leaves one out is refused by name.
- **[The rule for undo](#edits),** for the edits here and for those of Slice 4. A refusal names the part that changed, all the way to the page. Two edits from two tabs on the same entry of a layout are a conflict, as they are for undo. `RemovePortraitLayout` refuses while a look still has upright pictures, and `SetLook` refuses upright pictures without an upright layout. So restoring a version takes those pictures out before the layout.

**Verify** A removed id that the grid still shows, an id with a dot, twelve symbols on a 6 by 5 grid, windows with and without an overlay, and a new picture for a symbol with a shadow and a bonus picture: with both, with one cleared, and with one forgotten. Undo and restore of each, with the generated series of edits from [the rule for undo](#edits), also for the edits of Slice 4. A lock set or taken off after the edit, on the part, its parent or its child. A lock is undone while another lock stands on its parent. A restored version with a grid out of range is refused, and so is one where a look has upright pictures without an upright layout. Restoring a version that has neither the layout nor those pictures works. An old receipt of each of today's edits still passes recovery.

### Slice 6: Edit pieces, shadows and sets

- **Status:** merged in #829
- **Merge:** on green
- **Depends on:** Slice 5, shared-scene-format/1
- **Risk:** data, shared protocol
- **Touches:** `libs/scenaria/scene/**`, `libs/scenaria/revisions/**`, `libs/scenaria/refinements/**`, `apps/scenaria/tests/whole-game-sets.test.ts`

**Outcome** A piece can be added or removed, and can get a new picture together with everything made for it. **Changes for members** None, as in Slice 4.

- Add and remove a prop, such as the logo. Its shadow and its light, as children or with `castBy`, and its entries in looks and in upright go and come back with it. One edit for the shadows and lights of one or several pieces.
- **The edit that changes a set together** ([Edits](#edits)), over one or several pieces, with their upright and bonus pictures and the shadows and lights made for each. It finds shadows and lights through the parent or `castBy`, and checks their locks and those of their groups too. `independent` learns that a piece and what names it with `castBy` belong together.
- It lifts the refusals of [the format plan's Slice 4](shared-scene-format.md#slice-4-scenaria-keeps-the-new-parts) for a new picture. Today's single edits keep them, and splitting again stays refused for such scenes.

**Verify** A new picture for a host with a shadow and a light that are not its children, an upright and a bonus picture is one step and one undo. The same with both as its children. A set that leaves any of them out is refused by name. A piece and the background in one set. A locked piece protects its shadow and its light. So does a lock on one of them or its group. One tab moves a piece and another changes its shadow or its light, and the second gets a conflict. A removed piece with a shadow, a light, a bonus and an upright picture comes back whole by undo and by restore. The generated series of edits from [the rule for undo](#edits) cover these edits too. Backup and recovery pass.

### Slice 6a: A light that casts the shadows

- **Status:** merged in #840
- **Merge:** on green
- **Depends on:** Slice 6, Slice 10, shared-scene-format/9, shared-scene-format/9b
- **Risk:** data, shared protocol
- **Touches:** `libs/scenaria/contracts/**`, `libs/scenaria/scene/**`, `libs/scenaria/revisions/**`, `apps/scenaria/api/revisions.ts`, `apps/scenaria/api/http.ts`, `apps/scenaria/api/settings.ts`, `apps/scenaria/tools/local.ts`, `apps/scenaria/studio/scene/**`, `apps/scenaria/studio/live/**`, `apps/scenaria/hosted/README.md`, `docs/scenaria/design/README.md`, `apps/scenaria/tests/whole-game-storage.test.ts`, `apps/scenaria/tests/scene-light-edits.test.ts`, `apps/scenaria/tests/browser/scene-light-edit.spec.ts`, `scripts/ci/scenaria-browser-times.json`

**Outcome** In the local app, the user puts a light into a scene, drags it, and sees every shadow follow (Decision 29). Or the user adds a sun and turns it (Decision 31). Here "the light" is that one. The light that a piece itself has in the concept, elsewhere in this plan, is a glow in the format. **Changes for members** None on the live site, where `wholeGame` is off.

- **Edits:** add, change and remove the light, set where the ground ends and how flat it looks in a layout, and choose the light and its amount for one or several pieces. A look's strength and color for the light go through today's `SetLook`. They follow [the rule for undo](#edits). Removing a prop takes the light that it carries along, with its entries in looks. Removing a lamp or a sun takes only its own entries along. The undo is refused by name if the scene has another one of that kind by then.
- **Locks:** a lock on the layout protects the light's place and its strength, also the strength in a look. `SetLook` checks the locks of the lamp and of its parents when a look's entry for the lamp changes, and those of the sun for the sun's entry. Its undo compares them too. A lock on the artwork protects its reach, height, color, direction and rise, and a piece's choice of shadow with its amount. The background's lock on the layout protects the ground.
- **Add light** stands with the scene's pieces and asks **Lamp** or **Sun**. No scene gets one by itself. With a prop selected, a lamp belongs to that prop and moves with it. With anything else or nothing selected, it stands by itself, as a small lamp mark that only the editor shows and that can be dragged. It is not offered when the scene has a lamp, or for a prop that takes the light, and says why. A sun stands by itself, and a scene has one at most.
- **A new sun** has a strength of 0.6, a direction of 45 and a rise of 45 degrees, so its shadows fall to the right and towards the viewer. **A new lamp** has the color `#ffb254` and a strength of 0.6. Its reach is a third of the layout's width and its height a thirtieth, as in the demo. The pieces stay on **From the picture** until the user changes them, and **Use the light on every piece** stands right beside the new light.
- **For a piece:** **Shadow** with **From the picture** and **From the light**, and with the light an **Amount** from 0 to 1, which starts at 1. **Use the light on every piece** gives all of them the light with one amount. It is one undo, and leaves out the piece that carries the lamp and the frame. A frame has the choice as well, for one that stands on the ground. The server finds its foot in each picture that it shows. A picture that it gets later has none until the user chooses again. **For a lamp:** Strength, Reach, Height and Color. **For a sun:** Strength, **How high**, and Direction as a small dial that can be turned with a finger. **For the scene:** Ground, as a line that can be dragged, and its flatness. The page shows the landscape layout in its normal look, as today. Upright and looks get their controls with their own screens.
- **Everything moves while dragging,** also with a finger. It uses the shared calculation for each step, and does not check the whole scene again. One drag is one saved edit.
- It uses the parts and the style of today's side panel. It has no mockup of its own. The owner saw the effect in the demo and judges the controls in the preview. Slice 24 later moves the choice into its Shadow panel.
- **The preview** is a local app with a database of its own. It opens a made-up scene, and one with real pictures that stay outside the repository. A light in a lasting project waits for the same list as Slice 15, with a release that has this slice and the format's Slices 9 and 9b. If Slice 15 has turned `wholeGame` on by then, a setting of its own keeps the light off in lasting projects until that is so.
- **It does not wait for the phone** (Decision 34). The light is only in the local app on a computer. [Slice 10 of the format plan](shared-scene-format.md#slice-10-mechanaria-shows-the-light) measures it on the owner's phone, with a lamp and with a sun, before a player sees it.
- **It does not hold up anything.** If it and the splits, the default of Slice 2c or a first screen need the same person, machine or file, this slice waits.

**Verify** Each edit is applied, undone, redone, rebased and restored, with the generated series of edits. A lantern that is dragged takes its light along, and one undo brings both back. A piece goes from the picture to the light and back, and its own shadow is unchanged. A locked piece, a locked light and a light on a locked prop. One tab moves the lantern and another changes its light. A second lamp, a second sun, a lamp on a `lit` piece and values out of range are refused by name. A lantern is removed, another lamp is added, and the undo is refused. A sun is turned all the way round, by mouse, finger and keyboard. A frame gets the light, and its foot is where it stands. A scene that nobody gave a light has none after every other edit. With `wholeGame` off, each edit and a restore of such a version is refused, and the page offers no light. Upright and a look keep their own place and strength. Backup and recovery pass. Drags with a mouse and with a finger, at a computer's and a phone's width. The report has the measured times and a short clip.

### Slice 7: Keep steps and tries

- **Status:** merged in #802
- **Merge:** on green
- **Depends on:** Slice 4, shared-scene-format/4
- **Risk:** data, shared protocol
- **Touches:** `libs/scenaria/contracts/**`, `libs/scenaria/jobs/**`, `libs/scenaria/queue/**`, `libs/scenaria/tries/**`, `libs/scenaria/concepts/**`, `libs/scenaria/scene/commands.ts`, `libs/scenaria/revisions/index.ts`, `apps/scenaria/worker/**`, `apps/scenaria/api/jobs.ts`, `apps/scenaria/studio/home/Jobs.tsx`, `apps/scenaria/hosted/**`, `apps/scenaria/tests/tries.test.ts`

**Outcome** A step with three tries can run, stop, go on and be backed up. **Changes for members** None. No screen starts such a job yet.

- All shapes at once ([New records](#new-records-and-rollback)): the game plan, the job of a step with the areas it needs, its tries with measures and why one was made again, the pick with the one it replaces, the chat actions, and the record that starts a scene from pieces, where each piece may bring a shadow and a light of its own. There is no new table.
- A worker step that makes three pictures by a given workflow, saves and measures each, and records a failed one ([Tries and picks](#tries-and-picks)). It strips the image host's workflow from each picture. Backup and recovery check each try's picture, the pick and the first job. `apps/scenaria/hosted/README.md` adds these records to what must be updated first.

**Verify** Stop after one try and after two, and going on makes only the missing ones. One rejected picture is sent once, is shown as failed, and the job completes. All three fail. Cancel after two keeps both. A saved try holds no workflow text. Backup names a missing picture. A made-up record that starts a scene, with a prop that has a shadow and a light and a frame whose shadow and light name it with `castBy`, passes validation, backup and recovery. Today's jobs are stored and retried as before.

### Slice 8: Pick a try and ask for more

- **Status:** merged in #814
- **Merge:** on green
- **Depends on:** Slice 7
- **Risk:** data, shared protocol
- **Touches:** `libs/scenaria/tries/**`, `apps/scenaria/api/tries.ts`, `apps/scenaria/api/http.ts`, `apps/scenaria/api/private-dev.ts`, `apps/scenaria/hosted/**`, `apps/scenaria/tests/pick-a-try.test.ts`

**Outcome** The server keeps one pick for each step. **Changes for members** None. The routes exist only while `wholeGame` is on. It holds the pick, **Keep it as it is**, three more tries, and the list of steps with their tries, by the rules in [Tries and picks](#tries-and-picks).

**Verify** The same request twice is one pick. Two tabs pick at once, and the second gets a conflict. An old request that comes again after a newer pick changes nothing. Refused: a pick or three more while any job of the step is queued, waiting, running, paused or interrupted, a try of another project or of another step, which includes the same step of an older concept, and a failed try. A pick on the older concept's own step works. A pick from the second job lands on the first. A cancelled job, and an interrupted one that was dismissed, can be picked from.

### Slice 8a: Turn an idea into a game plan

- **Status:** merged in #821
- **Merge:** on green
- **Depends on:** Slice 7
- **Risk:** security, data, shared protocol
- **Touches:** `libs/scenaria/planning/**`, `libs/scenaria/contracts/tries.ts`, `apps/scenaria/api/planning.ts`, `apps/scenaria/api/http.ts`, `apps/scenaria/api/settings.ts`, `apps/scenaria/tools/**`, `apps/scenaria/hosted/README.md`, `apps/scenaria/README.md`, `apps/scenaria/tests/plan-idea.test.ts`, `docs/plans/scenaria-whole-game.md`

**Outcome** The local app turns a short idea into a complete game plan, by the rules in [From an idea to a plan](#from-an-idea-to-a-plan). **Changes for members** None until Slice 19 shows the form. The route exists only in the local app and only while `wholeGame` is on.

- **`POST /plan-idea`** needs a signed-in account, like every route that makes something. It takes the idea of at most 2,000 characters, the grid, an optional list of symbols, the plan as it stands with the names of the fields that the user has set, an optional single field for **Suggest again**, and the source, `subscription` or `openrouter`. It returns the plan and a list of what it changed, each with the field, the user's own words and the reason. It stores nothing. The local app's proxy and the larger limit for a request's size have to cover the route.
- **`GET /plan-idea`** says whether the program was found and is switched on, whether a key for OpenRouter is there, which models are set, and the estimated cost. It asks no model and never returns the key.
- **What the agent does not decide:** the grid, the kind of windows and whether there is a bonus look come from the form, with a strip for each reel and no bonus look as the start. Without a list of symbols it proposes ten names, and code makes their ids from them. It also chooses which six the concept paints, from its own names or from the list that the user gave.
- The plan is stored when the user starts to paint, with the optional `idea` that this slice adds to `GamePlan`. The slice also adds the value `columns` to its `windows`.
- **The conversation is deleted, also from the program's own store.** The app notes it before it sends the idea, so the next start can delete what a crash left behind. The program's own other conversations, settings and sign-in are never touched.
- **A check of the tools:** ideas that ask the program to read a file, run a command, open an address and call a tool. The pull request and the README say what was refused and what was not. If tools cannot be locked, that is a known risk for the owner's own ideas and does not stop the slice.
- **The two sources share one contract:** the same rules and the same kind of reply. The user's choice says which one is asked, and no failure starts the other one. OpenRouter gets the idea, the user's fields and the rules, and nothing else.
- **Building and testing cost nothing.** Tests use stand-ins, and real calls go to the subscription only. The pull request says that no real call to OpenRouter was made, and lists the steps for the owner's first one.
- **A test chooses the model.** It starts with the one that Emotiona's chat uses. Twelve ideas of one short sentence are written down before the first run, each with the wishes that must stay and the rules that it breaks. At least four break a rule, such as a crowded street, a room, a place on water, a tower at the side and a symbol that carries writing, and two bring a list of symbols. Each runs twice. The planner reads all replies beside the ideas. The agent gets all of [its rules](#the-agents-rules). The two that have not been through a full round are counted apart, and breaking one does not fail a reply. The model passes when 22 of 24 replies keep every other rule and every wish that breaks none, and give a reason for each change. A reply that was asked for once more counts by its second answer. When no answer arrives at all, that says nothing about the rules. The cause is written down, and the same idea runs again, at most twice. If more than two of the 24 stay without an answer, the test does not count. If it fails, the text of the rules is changed once and twelve new ideas are used. If that fails too, the same is done once with a stronger model of the same program. After that the slice stops and reports. The result goes into this plan. No picture is painted, and the graphics card is not needed.
- **The first test did not pass: 14 of 24.** Three replies had the colors as a list instead of one text, twice in a row. Six broke a rule about symbols, such as something white like bone in a night scene, a clock or a key. In three of these six it was only a symbol that the concept would not paint. One left out a fair without saying so. The figure, the frame and the ground were right in all 21 replies that could be read, apart from the English words that two Spanish replies could not have. All 21 figures faced the viewer. The text of the rules was a shorter version of [the agent's rules](#the-agents-rules), and most of the broken lines were missing from it.
- **The one change of the text before the second test:** the file gets every rule as it stands in this plan, and an example of the reply that shows the kind of each field, with `colors` as one text. The planner writes the twelve new ideas, and the build sees them only after the changed text is fixed.
- **The second test did not pass either: 18 of 24.** Every reply had the right form at the first request, and no symbol was too dark or too pale for a night scene. Every crowd, room and building was reported. Two replies lost a word for the mood, and one did not say that the figure had stopped its work. In three, one of the four symbols that the concept would not paint was thin, lacy or a stick. Without those three it is 21, which is still too few.
- **The third and last test** uses a stronger model of the same program, `gemini-4-neon-low`, and twelve new ideas. Before it, the text gets the small additions that these faults led to: the words for the mood, an action that is gone, leaves, a sea floor and the last look before the answer. If it does not pass, the slice stops and reports. If it passes, this model becomes the default setting.
- **The third test passed: 23 of 24.** Every reply had the right form at the first request and took 23 to 33 seconds. The one fault was two thin symbols that the concept would not paint. Seven of the passes were doubtful, for example two long symbols among the six. All 24 figures faced the viewer, and both replies about a workshop of robots kept polished metal off the frame. So `gemini-4-neon-low` is the default setting. The faults that are left are small, and the user can edit each field in Slice 19.

**Verify** With a stand-in for the program: a good reply, one with a missing field and then a good one, two bad ones, none in time, signed out, no allowance, not installed, and switched off. After each of these no request went to OpenRouter. With a stand-in for OpenRouter: a good reply, no key, a refused key, no credit, busy, a model that is gone, and none in time. The key is in no reply, log line, error, database, backup or started program, and is gone after its removal. An idea in another language, one that is empty or far too long, and one that contains quotes, line breaks and an instruction to the agent. Fields that the user has set, and symbol ids of the math, come back unchanged. One field asked for again leaves all others as they are. Two ideas at once, and one of 2,000 characters with 64 symbols. The program's environment holds no key of the app. A program that starts another one and hangs leaves neither running. A plan with and without `idea`, and one with `columns`, through backup and recovery. The live site and the hosted app have no such route. Nothing of the conversation stays behind, also after the program was stopped halfway.

### Slice 9: Draw the guide, windows and overlay by code

- **Status:** merged in #789
- **Merge:** on green
- **Touches:** `libs/scenaria/reel-art/**`, `apps/scenaria/tests/reel-art.test.ts`

**Outcome** One small library draws everything about the reels that needs no model, and measures it. **Changes for members** None yet.

- The guide for a concept, with an opening of [the starting size](#reels). The mask and the overlay from the same settings. A soft shadow for a symbol. Windows measured from a frame, with even rows and columns, and starting values when a measurement makes no sense. The size of the opening and the open share, with the size on a phone. All limits are one setting. The smallest size for a game's symbols. Pure code for the browser and the server.

**Verify** Grids of 3 by 3, 5 by 3 and 6 by 5 with both kinds of window. A space so large that a window would vanish, a bar as dark as its openings, nothing below the bottom row, an opening that the columns do not divide, and a mask painted by hand. `checkReels` accepts every mask. The sizes match this plan.

### Slice 10: Make the editor ready for the new parts

- **Status:** merged in #800
- **Merge:** on green
- **Depends on:** shared-scene-format/3, shared-scene-format/4, scenaria-shared-ui/3, scenaria-shared-ui/4
- **Touches:** `apps/scenaria/studio/scene/**`, `apps/scenaria/studio/live/**`, `apps/scenaria/tests/whole-game-preview.ts`, `apps/scenaria/tests/browser/whole-game-editor.spec.ts`

**Outcome** Today's editor opens a whole game without hiding, breaking or offering anything wrong. **Changes for members** None on today's scenes.

- The spin preview passes the scene's symbols to `reelLength`, in `Canvas.tsx` and in `splits.tsx`. `Canvas.tsx` keeps every layout in the scene that it draws during a drag.
- **A redesign is not offered for a protected piece.** Chat's prompt field, drawing a shape, the comparison and the Inspector's list of pictures ask the format's shared check, and say why.
- A scene with a mask is not always a three-layer scene. Split again and marking an edge ask for the split itself. **Fit grid** stays tied to the scene's shape, because older three-layer scenes have no record of a split.

**Verify** On the whole game: a drag stays smooth, a spin shows all listed symbols, and no protected piece offers a redesign, while a plain prop does. Every existing browser test passes unchanged, above all `reels.spec.ts`.

### Slice 11: Copy a scene into a game's folder

- **Status:** merged in #795
- **Merge:** on green
- **Depends on:** shared-scene-format/2
- **Touches:** `apps/scenaria/tools/export-scene.ts`, `apps/scenaria/api/database.ts`, `apps/scenaria/package.json`, `libs/scenaria/package.json`, `pnpm-lock.yaml`, `libs/scenaria/persistence/src/index.ts`, `libs/scenaria/scene/export.ts`, `libs/scenaria/provider/licenses.ts`, `apps/scenaria/tests/export-scene.test.ts`, `apps/scenaria/README.md`

**Outcome** One command writes a scene and its pictures in the form that Mechanaria reads. Scenaria has no way out today. **Changes for members** None. It is a command on the owner's machine.

- **It writes** `scene/scene.json`, each picture that the scene uses, and their entries in the game's `assets/manifest.json`. A new manifest gets an empty `sounds`. All other entries and all sounds stay as they are.
- **It deletes nothing.** It lists each entry whose ID and picture match this project's stored artwork and that the scene no longer uses, and each file that no entry points to any more because of this copy. If an entry that stays still points to a file, that file is not listed. The owner removes the listed ones by hand.
- **Git is the undo.** The game's folder must be in a Git repository. Every destination, which is each picture that the scene uses, the scene, the manifest, and `game.json` if it is updated, is either committed without open changes or not there yet. That also holds for a picture that is already there with the same bytes. If not, it refuses and names the file. There is no rollback of its own.
- **Everything is checked before the first write:** the scene, each picture, the forms of the manifest and of `game.json`, and the paths. For `game.json` this is only its schema version, the scene map and this scene's entry. Mechanaria checks the rest. No path leaves the game's folder, and the database, the artwork folder and the game's folder do not overlap.
- **A new picture gets a file name that no other file has,** made from its content. A file that is already there with the same name and the same bytes is used again. With other bytes, the command refuses. It never writes over a picture.
- **An entry that already has the ID** is updated only if the file it points to is inside the game's folder and has the bytes of a picture in this project's stored artwork, under any ID. Otherwise it came from elsewhere, and the command refuses.
- **The order is** pictures, scene, `game.json`, and the manifest last. If a write fails, the command stops, says which file failed and what was written, and tells the owner to undo it with Git before the next try.
- **`game.json` names the scene's version,** and Mechanaria's check fails when it differs. The command updates that one field, for this scene only, with the exact version it copied. If the file or the scene's entry is missing, it prints the version instead.
- **A printed list of where each picture came from:** model, workflow, and whether the license allows commercial use. The table starts with today's models, and an unknown one reads "not checked".
- **It opens the database for reading only,** and changes neither the database nor the artwork folder.
- **Out of scope, and said so in the README:** another program that changes the folder during the copy, and a disk that fails in the middle of a rename.

**Verify** Copy, commit, copy again: every file has the same bytes, and Git shows no change. The scene passes `@slotbench/scene`, and the manifest has the form that Mechanaria documents. Scenaria's tests may not import Mechanaria, so its own check runs in Slice 31. Each of these stops the copy before the folder changes: a missing or damaged picture, a path outside the folder, folders that overlap, no Git repository, an open change in a destination, a destination that is there and not committed, also a picture with the right bytes, and a new picture's name that is taken by other bytes. No manifest, a manifest with sounds, and an entry with the same name from elsewhere, which is refused. A changed picture under the same ID updates its entry, and the old file is listed. An old picture is listed and still there afterwards. An unrelated one is not listed, nor a file that two entries share while one of them stays. A write that fails leaves the old manifest as it was, and the message names the file. `game.json` with two scenes changes only the right one.

### Slice 12: Use allowed models in today's builds

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 1, Slice 3
- **Gates:** the owner accepts Slice 3's models; for the live site, the owner's word for the worker's update and the downloads there
- **Touches:** `libs/scenaria/provider/**`, `libs/scenaria/splits/**`, `apps/scenaria/worker/**`, `apps/scenaria/hosted/**`, `docs/scenaria/design/README.md`, `docs/plans/scenaria-whole-game.md`, `apps/scenaria/tests/provider/**`

**Parked** with Slice 3, and woken by the same things. Nothing waits for it.

**Outcome** The three splits run on models whose license allows more, in the local app and on the live site. **Changes for members** The same choices, with other models behind them. If the owner does not want Slice 1's switch, this slice is the first fix there.

- New workflows for the splits' edits and the fills. A job keeps the workflow it was made with. The matched comparison and the update of D15 come first. The new models join `licenses.ts`. Slice 11 makes that table, and if this slice comes first, it makes it. So neither waits for the other.
- The concept itself still comes from FLUX.1 dev. So a scene is not free of its license yet, and the list of Slice 11 says so.

**Verify** Each workflow against the stand-in host: a missing file, a wrong size, an empty picture, a host that goes away. An old job retries with its old workflow. One real run of each method, with the pond.

### Slice 13: Add the models for a whole game

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 2e, Slice 7, Slice 9, Slice 11
- **Risk:** data, shared protocol
- **Touches:** `libs/scenaria/contracts/**`, `libs/scenaria/provider/**`, `libs/scenaria/reel-art/**`, `libs/shared/image-host/**`, `libs/scenaria/artwork/**`, `apps/scenaria/worker/**`, `apps/scenaria/tools/**`, `apps/scenaria/hosted/README.md`, `apps/scenaria/README.md`, `apps/scenaria/tests/provider/**`, `apps/scenaria/tests/browser/**`, `apps/scenaria/tests/reel-art.test.ts`, `scripts/ci/scenaria-browser-times.json`, `docs/plans/scenaria-whole-game.md`

**Outcome** The worker can run each step of a whole game with [the models of today](#models). **Changes for members** None. No screen uses them yet.

- **First comes the edge of the reels** (Decision 33). The functions of Slice 2e find the opening in a picture with emptied reels and judge it by [the four measures](#where-the-symbols-end). Before any other step gets its workflow, they run on pictures of the step that empties the reels: at least six landscape frames from four games, carved ones and a dark one among them. Someone else first marks the inner edge of each at four times the size. Each result is put together as frame, test tiles and empty reels, and shown at rest and in a spin. For two of the games this is also done in an upright layout, which has the same frame, mask and grid, scaled evenly. A frame with clear dividers, one with faint ones, one with lamps or a dark band painted on its board, and one with an arched or stepped top are among them. The finder that Slice 2e settled is the start, with its search for a starting box. Here the given mask comes from the model that finds the board by its name, and it often includes the frame. **If a measure fails, this step is not finished,** and the report names the picture and the side. The found opening is the first guess of a mask that the user can change, as today.
- **The rows and columns come from the part of the opening that can be seen,** so that each symbol is whole at rest. The two layouts share them, because a scene has one grid and one mask. A frame painted for upright alone is [later](#later).
- **The steps,** with [the trial's words](#words-that-worked): a concept on a guide with named symbols, a missing piece added, finding and cutting each piece, the reels cut with their frame, the frame's own edits, emptying behind a piece and behind the frame, symbols out of the frame, the hidden part of a piece, the margin, symbols lifted from the enlarged board, other kinds painted into the board, a sheet of symbols, a logo on its own and one in a close-up, the bonus looks, an upright background with supports, and enlarging. A board that is lit from inside is not part of it, because it cannot be taken apart yet.
- **New kinds of operation** for what a step cannot name today: a concept on a guide of any grid, with strips for reels and rows only for cells, finding a piece by words, an edit of the whole picture, a margin or an upright picture whose size differs from its source, a sheet, and enlarging. Each is a strict record and says the size of its result. They join the list in `apps/scenaria/hosted/README.md`, and the hosted worker refuses them.
- One fixed workflow for each step, with its files, settings, size and time limit. They need `wholeGame`. Slice 9's measuring of windows also learns a frame that has lines between the reels and none between the rows. Today it treats such a frame as one opening. The finder of Slice 2e gets [the search for a picture with emptied reels](#reels), and keeps an opening for each cell where bars stand between them. What is missing is named, and the app never downloads a model. **Each model is named in one place,** so another one can take over a step later without a change to screens or records.
- **Four things are not proven yet,** and get a test here first, with the runner of Slice 3. What counts as usable is written down before the first run, and each try has a seed of its own from a list of three.
  - **The hidden part of a piece, and the margin:** four finished concepts and the pond. **Symbols painted into a board that was empty:** the four concepts. At least one of the four has a face. Each passes with at least one usable try of three on every picture.
  - **The larger opening:** new concepts from four game plans, with both openings and the same three seeds, 24 in all. It becomes the start if both side pieces come out whole at least as often as with the smaller one.
  - **The planner judges by these marks, and the owner sees the page with the pull request.** So nothing waits for a gate. A step that fails gets no workflow, and [its fallback](#not-proven-yet) holds. A face that looks worse after enlarging gets the plain enlargement. The page also shows seconds and memory.
- The enlarger halves the result for a full scene on the image host. For lifting symbols it enlarges the cropped board four times and does not halve it. A picture may have 8 MB and 1,572,864 pixels today, so **both limits rise, wherever they are checked, for the enlarger's results and for the cutout of the enlarged board only,** to 3072 × 1728 and 1792 × 3072. The license table of Slice 11 gets each model.

**Verify** The four measures hold on every frame of the first step above, in landscape and, for two games, scaled into upright, and each of them fails on a picture that was made wrong on purpose: a mask that is a rectangle over a carved edge, one that is 4 pixels too wide, one that is 4 pixels too narrow, and rows that reach under the frame. Each workflow against the stand-in host: a missing file, a wrong size, an empty picture, a host that goes away. The hosted worker refuses each step. A concept above today's limit is still refused, and an enlarged background is not. A solid frame with lines only between its five reels measures as five strips, not as one opening. An opening with an uneven edge is found whole in a picture with emptied reels, a frame with solid bars between its cells gives one opening for each cell, and a picture where the color runs out into the frame gives none. One real run of each, with seconds and memory in the pull request.

### Slice 14: Pick a try on screen

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 8, Slice 10
- **Gates:** the owner approves mockup revision 7, screen 2
- **Touches:** `apps/scenaria/studio/tries/**`, `apps/scenaria/studio/live/**`, `libs/scenaria/ui/**`, `apps/scenaria/tests/browser/tries.spec.ts`

**Outcome** The user sees the picture before and three tries, and picks one with a click or a key. **Changes for members** None until Slice 15 starts the first job.

- Four pictures at the same zoom and place, each try with what was measured. Keys 1 to 3. **Use try**, **Three more tries** and **Keep it as it is**. A card in Chat for each step that waits, with earlier tries in its history.
- States: one ready and two running, a failed try, all failed, an interrupted job with **Go on**. `scenaria-shared-ui/6` touches the same folders. The later one rebases.

**Verify** A pick by keyboard, by touch and at 390 pixels wide. Another tab picks at the same time. Coming back days later. Six tries of one step. A screen reader hears the choice and the measures.

### Slice 15: Find and cut the pieces

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 9, Slice 13, Slice 14
- **Gates:** each reader in the format plan's list "Before anything writes a new part" runs a release with Slices 4 to 8, 8a and 13 here, all four added fields of the game plan, Slice 6a here if it is merged, and Slices 1 to 4 there, with its Slices 9 and 9b if Slice 6a is merged, for which the hosted worker needs the owner's word
- **Risk:** data
- **Touches:** `apps/scenaria/worker/pieces/**`, `libs/scenaria/pieces/**`, `apps/scenaria/api/**`, `apps/scenaria/studio/concept/**`, `apps/scenaria/tools/local.ts`, `apps/scenaria/tests/pieces.test.ts`, `apps/scenaria/tests/browser/pieces.spec.ts`

**Outcome** Any approved concept is cut into its own pieces, also one from today's prompt. **Changes for members** In the local app, **Take the picture apart** stands beside today's build.

- The user names what stands in the picture. Scenaria finds each by its words, and the user drags its area in today's view of the concept's regions. The areas go into the job. The grid is today's 5 by 3 until Slice 19.
- Each piece is cut out whole. **The frame is cut with its opening in one cut, by the background remover on the whole concept.** Code takes the connected part that holds the reels, less the side pieces. In the trial, a search for "board with symbols" found only the inner board, and one for "frame" only the lines between the cells. If that part runs into the picture's edge or misses a side, the frame is cut inside its marked area. Leaves or coral that grow out of a frame can be cut off, and the page says to look. Cutouts have no tries.
- **A side piece may stand in front of the frame.** It is whole, so it is cut first, and Slice 16's removal brings back what it covered: 8 of 8 in the trial. A piece behind something, or cut by a side of the picture, is named as not whole.
- **A side piece that the concept lacks** can be added first, by one edit with three tries. The page says that it will probably stand in front of the frame, and that three more concepts are the better way unless this one is by far the best. With the picked one, the picture counts as the concept. The same goes for writing on one sign or one symbol, which the user marks and names. A piece that cannot be cut is named, and is never painted from words.
- **A cut is checked at its edge pixels.** It is reported when the piece really runs into the edge of its area. Today's warning, "The crop may clip the glow or shadow", fires when something is only close, and it was wrong for both of the pond's lanterns.
- **A concept that leaves a side of the reels open** gets the offer to be made again first ([the rule](#what-a-concept-leaves-open)). **The frame's own edits** come before its cut: thinner bars, a plain board, or **another material**. The user names one material that fits the theme and gets three tries, beside the frame as it is. The concept's symbols are in all of them, because the best frame is the one that lets the symbols stand out (Decision 22). Another material is another step from the same concept, and the earlier tries stay in the history. The next step names the picture that the user goes on with. So this needs no new kind of record and no new screen. With the picked edit, the picture counts as the concept.
- This slice turns `wholeGame` on in the local app, and names the release that a rollback must not pass.
- **A piece is found by its name and then checked against its outline,** because a name can find only an apron. The outline is the connected shape that the background remover cuts and that holds most of the named part. If it is smaller than the named part, the named part stays. If it is up to 1.25 times as large, both together are taken. If it is larger but still the size of a piece, it is taken, and the page says to look. If it is larger than a piece, the named part stays, because the outline then holds a part of the board. This slice sets the largest size of a piece, as a share of the picture, on the trial's games. It was tried on side pieces only. **A prop made of two things,** such as a basket with cushions, is found as only one of them. The user can name both, and both areas become one piece.

**Verify** A frame with one window, with fifteen, and with nothing at the bottom. A named part whose outline is smaller, a little larger, much larger, and joined to the board. A piece that touches the edge of the picture, two that touch each other, one that nothing was found for, a glow that ends close to the edge, no side piece, one that stands in front of the frame, and one that was added. A try that moved the frame is pointed out, also one that was to change only its material. Two materials one after the other, going on with the first of them, and keeping the frame as it was. An interruption in each step. The live site shows none of it.

### Slice 16: Empty the background

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 15
- **Risk:** data
- **Touches:** `apps/scenaria/worker/pieces/**`, `libs/scenaria/pieces/**`, `apps/scenaria/api/**`, `apps/scenaria/studio/tries/**`, `apps/scenaria/tests/empty-background.test.ts`, `apps/scenaria/tests/browser/empty-background.spec.ts`

**Outcome** A background with nothing missing, and a frame without symbols. **Changes for members** Chat shows each step, and each is picked as in Slice 14.

- For each piece, an edit that names it and its light and says to add nothing. A close-up for small pieces, the whole picture for the frame. Where a piece stood in front of the frame, the frame's covered part and its full outline come from that piece's picked removal. Then the symbols are taken out of the completed frame. Code looks for the opening in that emptied picture ([Reels](#reels)). When it finds one, it makes two pieces: the frame with the opening cut out, and the empty reels behind it. When it finds none, the emptied frame stays one whole piece. Code takes a try only under the piece's outline, its shadow and its light, with a soft border. Next to the frame that place ends at the frame's outline and not at a box around it, because a box left slivers of the piece beside parts of the frame that jut out.
- **Remove what was left.** The user paints over what was left, such as a stub of stone or a warm light on the path, with today's brush. Three tries follow for that place only. Slice 18 puts the same button on the background in the scene.
- The margin, and the concept's own black bands. It starts from the emptied background, so it waits for those picks. A new pick makes stale only what was made from it, and says so.
- **The search for the opening** goes from a wide tolerance to a tight one, in fixed steps, with the finder of Slice 13. A shape counts only if it stays inside the cut frame and touches no side of the picture, after its holes are filled. So a color that runs out into the frame or the scene is no opening. A shape that reaches the border of the searched place, or lies clearly outside where the reels are known to be, has leaked. Then the next tighter step is tried. The first shape that did not leak and covers most of the reels is taken. If there is none, no opening counts as found, and the frame stays whole. This held on 13 games. An earlier rule judged a shape by how much of its box it fills. It is not used, because strips and curved edges fill less. Taking the box of all that the emptying changed was right in only one game of five.

**Verify** Pieces put back differ from the concept by at most 3.1 of 255 on average. A marked place changes, and nothing outside it. Light that reaches beyond the piece. A side piece close to a frame with parts that jut out leaves no sliver. A dark frame around dark reels gives its real opening or none, and never the whole frame or picture. Where an opening is found, the empty reels reach past it on every side, also where its edge is uneven, and bars between cells stay on the frame. A frame that is open at the bottom stays whole. A pick changed after the margin was made. A seam test along the margin and each patch. No usable try stops the step, and the concept stays.

### Slice 17: Open the scene made of pieces

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 6, Slice 10, Slice 16
- **Risk:** data
- **Touches:** `apps/scenaria/worker/pieces/**`, `libs/scenaria/pieces/**`, `libs/scenaria/scene/**`, `libs/scenaria/concepts/**`, `apps/scenaria/studio/live/**`, `docs/scenaria/design/README.md`, `apps/scenaria/tests/pieces-scene.test.ts`

**Outcome** The picked pieces open as one editable scene at twice the size, and it looks like the concept (Decision 15). **Changes for members** Background, frame, host and side piece move on their own. It is the first scene that stores new parts.

- The enlarged picture without symbols, the pieces taken from it under their own outlines, and the enlarged background with its margin. The safe area is the concept.
- **Each piece gets its shadow and its light from the concept** ([how](#what-a-concept-leaves-open)), as pictures of their own. The frame's are its neighbors in the tree and name it with `castBy`. A piece without any gets none.
- **One group holds the reels and their frame.** Where Slice 16 found the opening, the group lists from front to back: the frame, any overlay, the reels, the empty reels, and then the frame's shadow and light. The empty reels are a `panel`, so their variant needs a stored mask. The opening, 3 pixels larger under the solid frame, becomes the grid's mask, a gray picture at the size of the landscape layout with its margin. The grid stands in the part of it that can be seen. Where no opening was found, the group lists the overlay, the reels, the whole frame, and then its shadow and light. There is no `panel`, and the grid's mask comes from windows that are measured once. Today's three shapes stand in the grid until Slice 21. The first version is saved in one step. A piece that ends where something hid it is named.
- **The garden pond is built both ways,** as today's split and as pieces, and shown to the owner side by side with the concept.
- **Memory** is measured on a finished game's worth of pictures, on a desktop, at phone size and in the worker, against [the limits](#sizes). Drawing builds on the format plan's Slice 3, which changes `composite.ts`.

**Verify** With a found opening, [the four measures](#where-the-symbols-end) hold on the saved scene, at rest and in a spin. With a frame that is open at the bottom, such as the pond's, the frame stands behind the symbols and the mask cuts them off cleanly. Without symbols, the scene differs from the enlarged concept by at most 3.1 of 255. With their shadows and lights, the pieces differ less from the concept than without them. Moving each prop away, or the group of the reels with its frame, shows no copy of it, and its shadow and light go along. Two pieces close together, a piece without a shadow, and one whose removal left speckles. Undo, a named version, restore, backup and recovery. A worker that stops goes on without a second version. Without the enlarger the build stops, says so and keeps all picks.

### Slice 18: Show the whole scene

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 17
- **Gates:** the owner approves mockup revision 7, screen 3
- **Touches:** `apps/scenaria/studio/scene/**`, `apps/scenaria/studio/live/**`, `apps/scenaria/worker/pieces/**`, `libs/scenaria/scene/needs.ts`, `apps/scenaria/tests/browser/whole-scene.spec.ts`

**Outcome** The scene page shows layouts, looks and every kind of piece, and says what is missing. **Changes for members** Switches for landscape and upright, and for normal and bonus, once a scene has them. A list, **[What this game still needs](#what-this-game-still-needs-and-the-mockup)**, whose lines lead to the step that fills them.

- Overlay, own shadows and lights, and symbols in the Layers list, and **Remove what was left** on a background, which Slice 6's set edit saves. Edits go to the layout that shows. How much of the scene shows on a phone, a tablet and a wide screen, as an outline over the margin.

**Verify** A move in upright leaves landscape alone, also with undo after a switch. A drag during a switch is dropped. A scene of today shows no switch and no list. The list on a half-finished and a finished game, and with a picture from a non-commercial model. At 390 pixels wide, and by keyboard.

### Slice 19: Plan a game and paint its concept

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 2b, Slice 8a, Slice 17, scenaria-shared-ui/5
- **Gates:** the owner approves mockup revision 7, screens 1, 1a and 1b
- **Risk:** data
- **Touches:** `apps/scenaria/studio/home/**`, `apps/scenaria/studio/plan/**`, `apps/scenaria/api/**`, `apps/scenaria/worker/concepts.ts`, `apps/scenaria/worker/creative.ts`, `libs/scenaria/concepts/**`, `apps/scenaria/tests/plan-game.test.ts`, `apps/scenaria/tests/browser/plan-game.spec.ts`

**Outcome** A new game starts from an idea, its grid and its symbols, and its concept fits them. **Changes for members** In the local app, **Plan a game** stands beside today's prompt.

- **First one box for the idea,** and the grid. **Write the plan** fills the form through Slice 8a, and each field shows whether its words are the user's or proposed, and why a wish was changed. The user edits any field, asks again for one or for all, and then starts to paint. The form can also be filled by hand.
- **A comparison before this becomes the normal way:** four ideas, each painted from the bare idea and from the agent's plan, with the same three seeds. The page says how many concepts of each are usable. The owner looks at them.
- The form with everything in [the first step](#from-words-to-a-scene). Another grid or symbol list needs a new concept.
- Three concepts on the guide, with [the trial's words](#words-that-worked). **The request names six symbols:** the six that the plan names, or the first six of the list if it was filled in by hand. The user can mark others. Unnamed ones are not painted, and Slice 21 adds the rest. **The form follows the four rules.** It asks for a place with open ground on both sides, a style and colors, each in its own field, and says why a building, a machine or water goes wrong. It never refuses a text. **Each concept has a seed of its own, which is kept with it** (Slice 7's record already does). **Three more tries** takes new seeds and the same words, because a missing side piece or a sign in the scenery comes from the seed. Scenaria never changes the words by itself. After six tries without a pick, a second choice stands beside **Three more tries**: the words for three parts, with a note that they keep both side pieces more often and that the symbols may come out weaker. No check knows for sure whether a piece is missing, so the choice does not claim it. A third choice, **Light the board from inside**, is for symbols that are too dim. It comes only if the owner likes the look and a later trial has shown that such a board can be taken apart. It makes three tries with new seeds, as every step does. A round has three concepts (Decision 25), which is what the record of a step holds. Keeping the seed of a picture that the user likes, and changing only its words, would need a new field there. That has to be decided before Slice 15 stores one. **A concept whose only fault is its symbols can still be picked.** Slice 21 paints others into its board, and the page says so when it names empty cells. Very dim symbols set off that check too. The user sees the rest. **Empty cells and black bars** are named on a try. A board counts as empty when the brightness inside the guide's cells hardly varies: the median of its standard deviation, measured 14 pixels inside each cell, is under 20 of 255. **The opening is measured before the pick,** with the grid's distance and the open share. One that is too small says how large a symbol would be on a phone ([Reels](#reels)). **The check of the reels' edge** is that of Slice 2b, for every grid, also the ones for upright, and with symbols in the cells. A grid of 3 columns starts with an opening of 27.6% of the width. Today's reel area accepts no less than 35%, so games made this way never go through that check. After the pick, Slice 15 starts with the pieces that the plan named.
- **A note on each try** says what the [check of the whole concept](#what-whole-games-by-rule-showed) did not find, such as "The thing on the right may be cut off." It never hides or refuses a try, and nothing is painted again by itself. The check is four searches by name: the board, the frame and both side pieces. Each piece must be on its own side, not cut by the picture's edge, and less than a tenth of it may lie inside the opening. Its count of the symbols was proven for 5 by 3 only, so other grids get no note about symbols. It cannot see writing, a figure from behind or a whole slot machine. In the trial it took about 20 seconds for a concept. It runs after the picture is shown, so nobody waits for it. **After six tries without a pick,** the page also advises to change the text, because the fault is then often in the theme.

**Verify** Grids from 3 by 3 to 6 by 5. Three more tries have three new seeds and the same words. A piece that is missing, one that is cut off and one before the reels each get their note, a good concept gets none, and a failed search says nothing about the picture. An idea, a changed field, **Suggest again** for one field and for all, and the user's own words put back. No agent, and a form filled by hand. A list with one id twice, an id that the math would refuse, none, and twenty. A concept without a frame but with a board, with reels not bounded twice, with a small opening, with black bands, and with pieces that touch. The form after a reload. The live site shows no **Plan a game**. Backup and recovery.

### Slice 20: Draw pictures in the app's server

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 6, Slice 9
- **Risk:** data
- **Touches:** `apps/scenaria/api/drawn.ts`, `apps/scenaria/api/draw-thread.ts`, `apps/scenaria/api/http.ts`, `libs/scenaria/revisions/**`, `libs/scenaria/artwork/**`, `apps/scenaria/studio/scene/controller.ts`, `apps/scenaria/tests/drawn.test.ts`

**Outcome** Windows and shadows share one safe way to save pictures that code drew ([how](#pictures-made-by-the-apps-server)). **Changes for members** None until Slice 22. The helper has limits on size, time and memory that fit the hosted API's 512 MB. A request with brush strokes may have 1 MB, and others keep today's limit. Files of a drawing that was not saved are deleted, not set aside. The panels send through `SceneController`, which today drops a request that comes while it is busy. It keeps the last position of a slider and sends it next.

**Verify** The same request twice gives one version and the same pictures. A failure after the first of three pictures leaves none. An old version or a locked piece is refused before anything is drawn. A drawing that takes too long is stopped, and the server answers others meanwhile. Two requests, also of two projects, run one after the other. The scene changes during a drawing: it is refused, no file stays, and the last slider position is drawn on the new version. Recovery accepts the receipts.

### Slice 21: Paint the symbols

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 18
- **Gates:** the owner approves mockup revision 7, screen 6
- **Risk:** data
- **Touches:** `apps/scenaria/studio/symbols/**`, `apps/scenaria/worker/symbols/**`, `apps/scenaria/worker/creative.ts`, `apps/scenaria/api/**`, `libs/scenaria/symbols/**`, `docs/scenaria/design/README.md`, `apps/scenaria/tests/symbols.test.ts`, `apps/scenaria/tests/browser/symbols.spec.ts`

**Outcome** Every symbol of the math has its own large picture in the game's style (Decision 11). **Changes for members** The symbols of the concept are there at once. Missing ones come in three tries, and the user picks for each symbol.

- **First, the concept's own.** The board is cropped from the approved concept with its symbols, enlarged four times without halving, and cut by the background remover into single symbols. No model paints. The user says which symbol of the list each one is, because the model paints other kinds than asked for. The best copy of each kind is proposed.
- **Then the missing kinds, painted into the concept's own board,** six at a time, and lifted in the same way. That kept the scene's light where a sheet came out flat. The same step replaces symbols that the concept painted dim, or with numbers on them, with [words of its own](#words-that-worked).
- **A sheet of large symbols is the other way,** and as good (Decision 22). **Try a sheet too** makes one for all symbols or for the marked ones, also for kinds that were lifted. It starts from the concept's symbols, or from a picked sheet.
- **Each symbol shows every picture it has side by side:** from the concept, from the board and from each sheet, in its cell on the reels and large. The user picks for each symbol, or takes one way for all. A symbol that was not picked is kept, and a later pick is one more edit. Six or four to a sheet ([Sizes](#sizes)). **Again for these** paints only the wrong ones, on the board or on a sheet.
- **A concept without symbols** has none to lift, and Scenaria says so. Then the first six are painted into its empty board, with words of its own, and the rest follow from them. An early try at this kept the grid in only 1 of 3, and Slice 13 tests it with new words. If it fails there, the sheet takes its place and starts from the concept's pieces.
- **The words for a sheet name what makes the concept's symbols look good,** such as their glow. That brought the glow back in 4 of 6 sheets. A coin had a mark in 5 of 6.
- **The ground of a sheet is plain and dark.** On a bright color that no symbol uses, none of 6 sheets was usable: the symbols came out pale or in another style. An enclosed patch, such as the eyes of a mask or the inside of a ring, cannot be told from a part by a rule. So the user clicks it as hole or part. Coins often come with a letter or mark, so the page says to look.
- Each symbol gets a shadow layer made by code. All picks go into the scene as one edit.

**Verify** Eight, ten and twenty symbols. A concept that painted three of six kinds, one kind twice in different forms, a concept with no symbols, and one whose symbols are all dim. The same symbol lifted and from a sheet, one picked from each way in one game, one way taken for all, and a change of mind later. One missing on a board and on a sheet, two that touch, one cut by the edge, dark on dark. A hole and a part of the same color. An id with a dot. A pick changed after a bonus picture was made changes the set.

### Slice 22: Adjust windows and overlay

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 18, Slice 20
- **Gates:** the owner approves mockup revision 7, screen 5
- **Risk:** data
- **Touches:** `libs/scenaria/reel-art/**`, `apps/scenaria/studio/reels/**`, `apps/scenaria/studio/live/**`, `apps/scenaria/api/reels.ts`, `apps/scenaria/api/http.ts`, `apps/scenaria/tests/reel-art.test.ts`, `apps/scenaria/tests/browser/reel-windows.spec.ts`

**Outcome** Windows, soft edges and symbol size change live, with no model (Decisions 8 and 9). **Changes for members** A panel for the reels with sliders, the reading of how open the windows are, and **Fix by painting**.

- One strip for each reel, one opening, or one for each cell, space, corners, the overlay's three settings, and the size and shadow of the symbols. Windows can be moved and sized by hand, together or by row and column. The overlay can also be drawn from a found or painted mask, so soft edges do not cost the found opening. A slider that would replace a painted or found mask asks first. The hole in the frame's own picture never changes here.
- **A rim of light behind the symbols,** thin and soft, for dark symbols on dark reels. It has a color, which starts as the scene's own light color, and a strength. It starts at none. Half of what the trial called full is the most that the slider gives, because more looks like a sticker. Code draws the rim and the dark shadow into the one shadow picture that a symbol has, from both settings, so changing one keeps the other. A bonus look that only tints its symbols keeps the rim's color.

**Verify** A quick back and forth on a slider ends as one edit and one undo. A window larger than the frame's hole is pointed out, not refused. The live picture and the saved one are at most 2 of 255 apart. A failed save, and a locked reel set. Upright and bonus follow at once. Changing the shadow keeps the rim, and the other way round. A rim at none gives the same picture as before.

### Slice 23: Make the logo

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 18
- **Risk:** data
- **Touches:** `apps/scenaria/worker/logo/**`, `apps/scenaria/worker/creative.ts`, `apps/scenaria/api/**`, `apps/scenaria/studio/live/**`, `apps/scenaria/tests/logo.test.ts`

**Outcome** The title stands in the scene as its own piece (Decision 5). **Changes for members** **Make the logo** in the list of what is missing. It uses the screen of Slice 14.

- **It is painted on its own,** from words that name the title and the material of the theme, on a plain ground, and cut by its outline. That spelled 14 of 14 short titles right.
- **The second way** paints it into a close-up of the scene, so its light fits, and lifts it by the difference from the same close-up without it. The user can choose it. The board as a picture to follow is not used.
- The user checks the spelling. Scenaria shows the title in large letters beside the tries and does not claim to read it. It becomes a prop without a glow. A new logo replaces the old one as a set.

**Verify** Both ways, with a title of one word, of four, with an accent and with a digit. One with a stray mark is shown, and the page says to look for it. A logo that touches the frame, one that leaves its close-up, and one with a part almost of the background's color.

### Slice 24: Set the shadows

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 18, Slice 20
- **Gates:** the owner approves mockup revision 7, screen 4
- **Risk:** data
- **Touches:** `libs/scenaria/shadows/**`, `apps/scenaria/api/shadows.ts`, `apps/scenaria/api/http.ts`, `apps/scenaria/studio/shadows/**`, `apps/scenaria/studio/live/**`, `docs/scenaria/design/README.md`, `apps/scenaria/tests/shadows.test.ts`, `apps/scenaria/tests/browser/shadows.spec.ts`

**Outcome** The user sets each shadow with sliders and sees it move (Decisions 6 and 17). **Changes for members** A Shadow panel for each standing piece. It starts with **From the concept** and its strength. **Drawn** has the settings of [the two parts](#shadows), **Use on every piece**, **Reset** and **Same in Upright**.

- One piece of code for the live picture and the final one. The panel reads its settings back from the artwork's record. The shadow is made again when its piece gets a new picture. It is found through the parent or `castBy`.
- **From the concept** is the picture of Slice 17, and switching back brings it back unchanged. A piece that the concept did not have, such as the logo, and a piece that was moved far or turned, are offered the drawn one. The panel also takes over **From the light** of Slice 6a. A glow has its strength only.
- **The owner sees the result in a real scene.** "I think so" was about the tool reaching a good shadow, so the report shows each piece before and after, and says so if one does not look right.

**Verify** A new picture shows within 50 milliseconds while a slider moves. Live and final are at most 3 of 255 apart. A piece with two feet, one with a hole, one on a wall, and one that was moved, scaled and turned. A shadow that leaves the scene, and one that falls over another piece. From the concept to drawn and back gives the same picture. **Use on every piece** is one undo. Values out of range are refused.

### Slice 25: Make the upright layout

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 18
- **Gates:** the owner approves mockup revision 7, screen 7
- **Risk:** data
- **Touches:** `apps/scenaria/worker/upright/**`, `apps/scenaria/worker/creative.ts`, `apps/scenaria/api/**`, `apps/scenaria/studio/upright/**`, `apps/scenaria/studio/live/**`, `libs/scenaria/scene/upright.ts`, `libs/scenaria/scene/needs.ts`, `docs/scenaria/design/README.md`, `apps/scenaria/tests/upright.test.ts`, `apps/scenaria/tests/browser/upright.spec.ts`

**Outcome** The same scene plays on a phone held upright (Decision 4). **Changes for members** **Make upright** gives a first arrangement and three backgrounds to pick from. The user then moves and scales the pieces.

- A tall background from the emptied one, with its margin, at twice the size. No piece is repainted.
- A first arrangement by rule: the reels as wide as the safe area allows and scaled evenly, the logo above, the host and side piece where there is room. The pieces bring their shadows and lights from the concept. Those that need another shape in upright are drawn from settings, once Slice 24 exists.
- **Supports for the reels.** On a tall ground the board seems to float. So when the reels stand where the user wants them, one more step paints two supports and their shadow, with three tries. Code takes only what changed below and beside the frame, enlarges it to the size of the upright background, and puts it in there. The frame's shadow from the concept is then hidden in upright, because the supports bring one, and it shows again without them. The background without supports is kept. If the reels are moved later, Scenaria says that the supports no longer fit and offers the step again. A frame that stands on the ground needs none, and the user can leave it out.

**Verify** Grids of 3 by 3, 5 by 3 and 6 by 5. A very wide host, no side piece, no logo yet. Supports picked, left out, and made again after the reels were moved, each with one shadow of the frame and not two. The frame and symbols stay byte for byte. Screens of 390 × 844, 768 × 1024 and 430 × 932 show no bars and all of the safe area. The landscape layout stays byte for byte. A new landscape picture for the host shows in upright too.

### Slice 26: Make the bonus look

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 21, Slice 25
- **Gates:** the owner approves mockup revision 7, screen 8
- **Risk:** data
- **Touches:** `apps/scenaria/worker/bonus/**`, `apps/scenaria/worker/creative.ts`, `apps/scenaria/api/**`, `apps/scenaria/studio/bonus/**`, `apps/scenaria/studio/live/**`, `libs/scenaria/scene/looks.ts`, `libs/scenaria/scene/needs.ts`, `libs/scenaria/scene/upright.ts`, `apps/scenaria/tests/bonus.test.ts`, `apps/scenaria/tests/browser/bonus.spec.ts`

**Outcome** The game has a second mood, with every piece in its place (Decision 10). **Changes for members** Tries for the background in the bonus mood. For each piece and for the symbols: same picture, a tint, or another picture.

- An edit of the emptied background, in landscape and in upright. For upright that is the background with its supports, if they were picked. When the reels are moved later, this picture no longer fits either, and Slice 25's notice names it too. A tint in one flat color, first proposed by comparing the two backgrounds.
- **Another picture for a piece** comes first from two edits into the bonus mood, with the words used for the background: one of the whole concept, for the side pieces and the symbols, and one of the concept without its symbols, for the frame. In the trial the side pieces kept their place and are cut with their own outline. The frame and symbols shifted by up to 20 pixels, so they are cut again. A look has pictures and no places, so the frame itself cannot move. Code shifts the content of its bonus picture until the opening fits the windows. If it does not fit within 2 pixels, or a piece is not right, that piece is repainted by itself from its own picture.
- **Shadows and lights are not taken from the bonus pictures,** because two edited pictures differ everywhere. The normal ones stay, or a shadow is drawn from settings, once Slice 24 exists. A normal light that clashes with the bonus mood can be hidden there: the look gives it a clear picture.

**Verify** A look with only a background, only tints, and all repainted. A repaint that changes the outline is cut to the old one. A frame that shifted by 20 pixels in its picture fits its windows again without moving in the scene, and one that was stretched is refused. A light that is hidden in the bonus look still shows in the normal one. A tint and a repaint on one piece are not offered together. Removing the look, and undoing that. A missing upright bonus picture is named.

### Slice 27: Fix or complete a piece

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 18
- **Gates:** the owner approves mockup revision 7, screen 9
- **Risk:** data
- **Touches:** `apps/scenaria/studio/cutout/**`, `apps/scenaria/studio/live/**`, `apps/scenaria/worker/pieces/**`, `apps/scenaria/api/**`, `libs/scenaria/pieces/**`, `apps/scenaria/tests/piece-cutout.test.ts`, `apps/scenaria/tests/browser/piece-cutout.spec.ts`

**Outcome** The user paints what belongs to a piece, and can have its hidden part painted (Decision 7). **Changes for members** **Fix the cutout** with Keep and Remove, and **Complete what was hidden**.

- Today's brush, on the concept, for one piece. The piece is cut again from the enlarged concept. The background follows by code: the emptied picture under new parts, the concept's pixels under removed ones.
- **Complete what was hidden:** with the brush **Hidden part**, the user marks where the piece should go on, such as the feet of the pillars. Three tries paint it, and only the marked part is taken. The piece's own pixels stay. A piece that the picture's edge cuts off is not completed this way. That failed in 6 of 6 tries of the trial, and another concept is the answer.
- Everything made from the outline changes in the same set: shadow, light, bonus and upright pictures, and every background that shows the place. If one cannot follow by code, it is named and gets three tries.

**Verify** Add a cap that was cut off flat, remove a piece of wall, and paint over a neighbor. A completed foot leaves every other pixel alone. The bonus and upright backgrounds follow or are named. An empty result is refused. One undo brings back all of it. A piece that was moved is marked in its first place.

### Slice 28: Make the win pieces

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 11, Slice 21
- **Risk:** data
- **Touches:** `apps/scenaria/worker/win-pieces/**`, `apps/scenaria/worker/creative.ts`, `apps/scenaria/api/**`, `libs/scenaria/pieces/**`, `apps/scenaria/studio/live/**`, `libs/scenaria/scene/export.ts`, `libs/scenaria/scene/needs.ts`, `apps/scenaria/tests/win-pieces.test.ts`

**Outcome** The game has a win marker, a coin and a big-win piece in its own style, the picture half of point 7. **Changes for members** Three more lines in the list of what is missing. They use the screen of Slice 14.

- Coin and big-win piece by a swap on a sheet that code lays out from the scene's approved symbols, or on the approved symbol sheet, if the game has one. The marker has the shape of a window, with an open middle that code cuts.
- The format has no place for them in a scene. So they are the project's artwork, and Slice 11's copy writes the files, and their entries in the manifest have fixed names. Nothing in Mechanaria shows them yet.

**Verify** A marker for a square, a wide and a rounded window covers no part of a symbol. The coin at 24 pixels is still a coin. A copy with none, one and all three has the manifest's form. Backup and recovery.

### Slice 29: Start new games this way

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 19, Slice 22, Slice 23, Slice 24, Slice 26, Slice 27
- **Gates:** the owner has looked at the comparison and says yes
- **Touches:** `apps/scenaria/studio/home/**`, `apps/scenaria/studio/concept/**`, `apps/scenaria/studio/tours/**`, `docs/scenaria/design/README.md`, `docs/plans/scenaria-whole-game.md`, `apps/scenaria/tests/**`

**Outcome** In the local app, a new game starts with **Plan a game**. The three-layer split is one step further away. **Changes for members** The first page changes its order. Existing projects do not change. First a comparison, as [the rule for generation defaults](../../apps/scenaria/AGENTS.md#changing-generation-defaults) asks: Combined and the new way on the same four concepts, one of them the garden pond. Inputs, handwork, results and time go into this plan. Then D15 with the new default and why.

**Verify** The live site is as before. A project that was begun the old way can be finished. A missing model stops the step and is named. All tours run.

### Slice 30: Whole games on the live site

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 13, Slice 29
- **Gates:** the licenses are read again if anyone but the owner may make pictures there; the models of Slice 13 are on the computer that makes the live site's pictures; the owner sets how many steps an account may start in a day; the owner's word for the worker's update and for switching it on
- **Risk:** security, data
- **Touches:** `apps/scenaria/api/**`, `apps/scenaria/worker/server.ts`, `apps/scenaria/hosted/**`, `docs/scenaria/design/README.md`, `apps/scenaria/tests/**`

**Outcome** The live site makes whole games from a concept. **Changes for members** **Take the picture apart** and **Plan a game** appear there, for the accounts that may make pictures.

- `wholeGame` becomes allowed in the hosted settings, off until the owner's word. The new routes join the list for the named account, with the daily limit. The route of Slice 8a does not: the agent stays in the local app, and here the form is filled in by hand. The memory of a full build is measured under the live worker's 1 GB and the API's 512 MB. A full game's backup is made and restored once.

**Verify** Off is as before. A guest, a second account and a step above the limit are refused with a sentence. The image host is offline and comes back. A rollback to the release named in Slice 15 works.

### Slice 31: One new game, from nothing to a round

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 28, Slice 29, shared-scene-format/7, shared-scene-format/8
- **Gates:** the shared game file exists; Mechanaria can start a second game, which no plan owns yet
- **Touches:** `libs/mechanaria/games/**`, `docs/plans/scenaria-whole-game.md`

**Outcome** A new made-up game goes through every step in the product, and a round of it is played in both layouts. The owner judges it against the list of 11 points. **Changes for members** Mechanaria has a second game.

- Its grid and symbols come first. Everything in the scene is made with Scenaria's screens, and a step by hand there is a finding. Buttons, readouts, sounds, wiring and math come from Mechanaria and Emotiona, and are not counted. A report with each of the 11 points as met or not, the number of picks, the time, the tries used and the models. Faults become slices or bugs.

**Verify** Mechanaria's scene reader and `checkFrontend` accept the copied folder, with the win pieces. A full round in landscape and upright, on a computer and on a real phone. No symbol shows outside its window at ten moments of a spin. The list of Slice 11 names the model and the license of every picture. The scene beside its concept is in the report.

## Later

None of these is authorized here.

- **States of a symbol,** such as winning or dimmed (Decision 16). The scene format needs nothing for them. A glow or sheen is a clip in Animatica's motion document. A painted state is a picture that its `animation.pictures` names, and Mechanaria decides when a state plays. Two things are missing: a clip cannot darken or gray a symbol, and a light board needs a stronger or white glow. Both belong to [Animatica's plan](animatica-studio.md). Scenaria can paint an extra state picture with the same swap on a sheet of the approved symbols, so Slice 21 holds no place for it.
- **A light that flickers.** Slice 17 gives each light on the scenery its own picture, so Animatica can move it. The glow inside a lantern stays part of the lantern.
- **The shared game file.** It replaces the typed grid and symbol names (Decision 13). It has its own plan.
- **Showing the win pieces, a second game in Mechanaria, and a client for any game.** Later Mechanaria plans, as the [format plan](shared-scene-format.md#later) says. **Lettering and digits** are point 7's other half (Decision 5), and buttons and popups in the game's style also come later.
- **Changing a finished piece by words** when it has an upright picture, a bonus picture or its own shadow. Slice 6's edit can store it.
- **An upright picture painted from the finished concept.** An edit moves the pieces and keeps the look. A second one empties the reels to one flat panel. It gave the best upright pictures of the trial, but three things are open. The board changes its shape, and the trial chose four or five rows to fill it. A real game may not, because its math says how many rows it has. The format has one mask and one order of the pieces for both layouts, so an upright frame with another opening needs a change there. And the figure and the thing on the other side are part of the picture. One edit takes both out cleanly, but putting one of each back by rule worked in only 1 of 3, twice. A first test on one game said no: asked for five columns, three rows and the landscape proportions, 0 of 3 repaints had them. The landscape frame, scaled and set on the upright background without its board, looked right there, as Slice 25 plans it. A wide roof or ornament may run out of the picture at the sides, so that the symbols become larger. The test on two more games is open.
- **The painted light as a layer of its own,** so that a fire dims and flickers in the picture's own paint (Decision 30). One more edit paints the emptied background without the warm light. Code takes that picture only where the light was, which keeps out the moon or sun that the edit added in three scenes of four. The light is the background as it was painted, seen only where it is warmer, and it fades over the dark one. Open are: the shadows of Slice 6a are drawn right after the background, so such a layer would cover them. Cut pieces keep the light that is painted on them, also when the fire is dim. The edit has to come before the margin of Slice 16. It cannot move to another place, and a flame that should stay needs to be a piece.
- **The figure in another pose,** such as cheering on a win. The edit model painted a cheering one from the cut piece in 6 of 7 games, and code brought it to about the piece's size and to its colors. The format has one picture for a piece in each look, and nothing says when another one shows. That belongs with the states of a symbol above.
- **Water that moves.** Searching for "water" gave a clean area in 2 of 2 scenes, and shifting its rows looked right in stills. It is an effect for Animatica or Mechanaria, and Scenaria would only store the area. Two scenes are too few to plan it.
- **Refuse a nearly blank layer right after the split,** with a plain explanation and before the edit that looks for the reel area. On the pond, that edit painted a new frame on an empty picture, and the reason that the app gave was about the reels. It needs a slice of its own.
- **A download in the browser,** once someone other than the owner needs one.

## Considered and set aside

- **Letting Scenaria pick the best try.** The measures say what changed, not what looks good.
- **Adding a missing side to a finished concept.** It worked on the pond in 3 of 3 tries, but a good concept from the start is better (Decision 19).
- **A job that waits for the user's pick.** It would hold the queue, and a restart would have to bring back a question.
- **A new table for tries.** Results of jobs can hold them, and there is no maintenance window.
- **Waiting for allowed models before the live site changes.** The split has the same license as what runs there today, and every build until then would lose its concept.
- **A model for shadows.** It cannot be adjusted with a slider. Asked for contact shadows, the edit model changed nothing or darkened everything. Only the supports in upright bring a painted shadow.
- **Ways that failed in the trial:** all pieces painted on one sheet, the concept painted again at a larger size, a last polish or new light over the finished picture, an upright concept from words, also with a guide of its own, the reels painted again in upright so that they keep their number, and one removal for all pieces at once.
- **Models that were left out:** FLUX 3 Image Klein (a revenue limit, and hosted use is unclear), FLUX.2 klein 9B, FLUX.2 dev, Qwen-Image-2.1 and RMBG 2.0 (non-commercial).

## Risks

- **The agent's program can use tools on the owner's computer,** and an idea copied from elsewhere could try to make it do so. Slice 8a keeps it apart from the app and tests what it refuses. Nobody but the owner can reach it.
- **A later change of models.** All games are made with models that may not be used to earn money. If a game is to be sold, its pictures have to be made again with others, and those may be weaker. Slices 3, 3a and 12 are the way there.
- **The live site's license.** Slice 1 rests on the owner's own testing. It must be read again before anyone else makes pictures there, or before it earns money.
- **Up to one in three tries is unusable,** by the count of the trial games. Dark scenes are the worst, because a removal there leaves black holes or adds a fire. **Three more tries**, **Remove what was left** and the words that name one piece are the answer. If all fail, the step stops.
- **Something old reads a new record.** Then backups of the whole server stop. All shapes come first, a setting holds them back, and one gate checks every reader.
- **Many large pictures.** A finished game may have more than forty, and tries stay in history. Slice 17 reports the size of a project and of its backup. Cleaning up is not planned, because deleting needs the owner's word.
