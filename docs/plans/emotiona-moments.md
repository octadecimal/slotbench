# Emotiona moments

**Status:** proposed
**Area:** Emotiona

[Planning index](../plans.md) · [Studio analysis](studio-analysis.md) · [Studio playtest](studio-playtest.md) · [Optimizer until target](optimize-until-target.md)

**Goal** Let a designer see how often a game builds anticipation, falls one symbol short or goes quiet, then set goals for it, without ever changing what a spin pays.

## Why

A game is felt between its wins as much as in them. Emotiona measures return, hit rate and payouts, but not these moments. Playtest outlines reels for anticipation only on spins where the feature does not start, so the outline gives the result away. In one saved game it also outlines a reel that holds no trigger symbol. Nothing counts these moments.

They can also go wrong unseen. Studio's weighting tools can shift the mix of losing spins without changing a single payout, and no page would show it.

### Words

| Word | Meaning |
| --- | --- |
| Anticipation | The next reel takes longer to stop, because exactly one more trigger symbol would start a feature and that reel can still bring it. Reels stop from left to right. Each feature is counted on its own. A reel that can bring several trigger symbols at once may start a feature without anticipation. |
| One short | The spin ends with exactly one trigger symbol missing, and that feature did not start. |
| Quiet stretch | Spins in a row with no anticipation and no win above the bet. |
| The reels | The natural odds of the game's own reels. |
| The finished set | The stored, weighted spins that a game ships with. |

## Decisions

1. Emotiona should optimize for designed event frequencies, as it does for payout distributions and return. (2027-01-01)
2. Moments never change the payout or the odds. The result is decided first, and a test proves that the same seeds give the same results with moments on and off. (2027-01-01)
3. Near misses come only from the honest draw. Emotiona measures them against pure chance and warns. (2027-01-01)
4. A loss is never celebrated, and neither is a win at or below the bet. (2027-01-01)
5. The moment when a reel takes longer because one more symbol would start the feature is called Anticipation, in Studio and in new code. (2027-01-01)
6. Goals may change the reels, never the choice or the weights of the stored spins. (2027-01-01)
7. One short gets an upper limit and never a goal to reach. (2027-01-01)
8. With no setting, Studio points out a game where anticipation comes in more than 1 spin in 10. It changes nothing by itself. (2027-01-01)

**Proposed by this plan, not decided:** the check of the finished set warns and does not block an export. Slice 3 asks again once its limit has been tried on real games.

### The picture

![The Moments page for one saved game, with goals and optimizing marked as later](evidence/emotiona-moments/direction.png)

The owner approved the direction with this picture on January 1, 2027. It shows the whole idea at desktop width and is not the mockup of a slice. Slice 1 differs on purpose: it has no Final choice, no replay, no goals and no pass or fail marks. Each slice with a visible change gets its own mockup, at desktop and phone widths, before it is built.

## What we know before building

**The rules.** Read on January 1, 2027: [Great Britain RTS 7](https://www.gamblingcommission.gov.uk/manual/remote-gambling-and-software-technical-standards/rts-7-generation-of-random-outcomes) and [RTS 14](https://www.gamblingcommission.gov.uk/manual/remote-gambling-and-software-technical-standards/rts-14-responsible-product-design), [Nevada Regulation 14](https://www.gaming.nv.gov/contentassets/d6342a488e944e6aa02337fa9d3c94e5/regulation-14-as-of-08-26.pdf), [New Jersey 13:69E-1.28A](https://www.law.cornell.edu/regulations/new-jersey/N-J-A-C-13-69E-1-28A), [Ontario](https://agco.ca/en/book/export/html/245361) and [GLI-11](https://gaminglabs.com/wp-content/uploads/2018/09/GLI-11-Gaming-Devices-V3-0.pdf). All but Nevada forbid replacing one loss with a more exciting loss by name. Great Britain and Ontario forbid celebrating a return at or below the stake. None of them says in so many words that anticipation must stop once the feature is impossible. This plan concludes that from their demand for an honest display. It is a designer's reading, not legal advice.

**Reels can carry a different anticipation rate at little cost.** Checked on the real reels of a five-reel, ten-line game with anticipation in 1 of 16.5 spins, with its ride held at 1 in 83 to 84 and its pays unchanged. Two evaluators, written separately, agree on the results:

| Anticipation | Stops per reel | Return from lines | Any win | Largest move of one symbol's share | A line of five of the top symbol |
| --- | --- | ---: | ---: | ---: | ---: |
| 1 in 16.5 (today) | 20 | 75.03% | 26.35% | | 1 in 1,317 |
| 1 in 13.3 | 19 to 28 | +0.03 points | +0.01 points | 3.6% | 1 in 2,573 |
| 1 in 22.3 | 20 to 30 | +0.19 points | 0.00 points | 3.6% | 1 in 1,327 |
| 1 in 12.4 | 20 to 60 | −0.02 points | 0.00 points | 1.6% | 1 in 1,740 |
| 1 in 24.2 | 25 to 60 | −0.05 points | 0.00 points | 1.5% | 1 in 6,712 |

**A weak search does real damage while the headline numbers look right.** A first, simpler search also brought hits and wins back, but one symbol lost 18% to 47% of its share, and without a guard an award became impossible. Even the good reels can make a line of five much rarer or stand five equal symbols in a row. So the search needs limits on each symbol's share, on each award's odds and on stacks. This is one game. The trial in Slice 4 covers more.

**Goals can contradict each other.** With that ride rate, four reels with tickets and at most one ticket in view per reel, one short cannot come less often than about 1 in 10 spins. Stacked trigger symbols or a higher trigger count change that limit, so it must be calculated for each game.

## Slices

The direction is approved, but nothing is authorized for building. All slices wait until the ten games planned for the week of January 12, 2027 are done, unless the owner says otherwise. After that, the owner picks the slices to build.

### Slice 1: Count and show

- **Status:** proposed
- **Merge:** on green
- **Gates:** the ten games are done, and the owner has approved a mockup at desktop and phone widths
- **Touches:** `libs/emotiona/contract/src/**`, `apps/emotiona/api/src/**`, `apps/emotiona/studio/src/analysis/**`, `apps/emotiona/studio/src/model/analyze-view.ts`, `apps/emotiona/studio/src/studio/production.ts`, `apps/emotiona/studio/src/auth/service-transport.ts`

**Outcome** Analyze has a Moments page under Results. For a saved game it plays up to 1,000 natural spins and shows how often anticipation comes, a feature starts, a spin ends one short and the game goes quiet. It works without a generation run and has no settings. When the exact rate of anticipation is above 1 in 10, the page says so (decision 8).

**Changes for members** A new page shows what happens between the wins, and how often.

The slice covers:

- One Rust function that reads the game and a finished round and returns the round's moments. It takes both by shared reference and has no access to random numbers. The code that builds or weights the stored spins may not use it.
- Games whose Free Spins or Hold & Spin start from a count of trigger symbols on the first grid, before any grid effect. With both features, each has its own row. For any other game, such as one with a round counter, a trigger counted after cascades or a feature that a single symbol starts, the page says that it cannot count these moments yet. It never shows zero instead.
- An endpoint that takes the draft, a session seed and a number of spins. It uses the seeds of the natural playtest and returns one short record per spin, with the existing limits on work and response size.
- The exact rates on the reels, from each reel's stops. Games that draw each cell on its own show only the sample and say so.
- Four numbers, the thousand spins on one line, and the sample beside the exact rates with the range that 19 of 20 samples fall in. A natural sample is always chance, so it gets no pass or fail mark. The mockup for this slice shows only what this slice delivers. The colors, marks and tables follow the Studio style guide.

**Verify**

- For fixed seeds, the full round records are byte-identical with moments read and not read, and equal the natural playtest's records (decision 2). This covers every kind of round the page accepts.
- A test fails when the code that builds or weights stored spins uses the moments code.
- Hand-made rounds cover: anticipation that ends in the feature, anticipation that does not, a reel without trigger symbols that never gets it, two trigger symbols on one reel, a game with both features, and the last trigger symbol on the last reel.
- Exact rates equal a full count of every stop on a small game, and independently calculated figures for one real five-reel game.
- A browser test opens a saved game with no run, samples it and reads the page at 1440px and 390px.
- A game with an exact anticipation rate above 1 in 10 shows the note of decision 8, and one at or below it does not.
- A game with a round counter, and one whose feature starts from a single symbol, show the message and no zero.

### Slice 2: Honest anticipation in Playtest

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 1
- **Gates:** the owner has approved a mockup
- **Touches:** `apps/emotiona/studio/src/playtest/**`, `apps/emotiona/studio/src/grid-motion/**`, `apps/emotiona/studio/src/analysis/**`, `apps/emotiona/studio/src/model/registry.ts`, `apps/emotiona/studio/src/studio/**`, `apps/emotiona/api/src/playtest.rs`, `apps/emotiona/api/src/jobs/playtest.rs`

**Outcome** Playtest outlines a reel only while that reel can still bring the missing symbol, and does so the same way whether the feature then starts or not. A mark on the Moments page replays its spin.

**Changes for members** The outline no longer gives the result away. The "1 short" note after a losing spin is gone, because it draws attention to a loss.

The slice covers:

- Both playtest responses, for the draft and for a generation run, carry the moments from Slice 1 beside each round. The round itself stays as it is. Studio stops working out near misses on its own.
- When anticipation ends in nothing, the outline leaves and nothing else is shown or played (decision 4).
- Reduced motion and the quick-stop behavior stay as they are.

**Verify**

- For the same two first reels, the steps shown before the deciding reel stops are equal for a winning and a losing spin.
- A reel without trigger symbols is never outlined.
- After anticipation that ends in nothing, no outline, no "1 short" note and no sound remains. The same holds for a spin that ends one short without anticipation.
- A browser test selects a mark on the Moments page and sees that same spin replayed, with the same payout.
- Existing playtest seeds give the same rounds and payouts as before.

### Slice 3: The finished set against its reels

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 1
- **Gates:** the owner has approved a mockup
- **Touches:** `libs/emotiona/contract/src/generation/**`, `apps/emotiona/api/src/jobs/**`, `apps/emotiona/studio/src/analysis/**`

**Outcome** For a generation run, the Moments page compares the weighted finished set with the reels. It warns when one-short spins, or anticipation that ends in nothing, come up more often than the reels give.

**Changes for members** The Final choice on the Moments page works, and a warning names the moment and both rates.

The slice covers:

- Rates from the effective weights of the whole set, not from a sample. Missing probability stays visible, as elsewhere in Analyze.
- A proposed limit: warn when a rate is at least 10% above the reels and also more than three standard errors above them. The standard error uses the effective size of the weighted set, which is smaller than its number of spins. The slice checks this limit on at least three finished games and records the results before it is fixed. A rate too rare to judge is shown as such.
- It reads the first grid of every stored spin, so the event limit of the existing breakdown does not cut the set short.
- The check looks at all spins and at losing spins alone, because weights can move losing spins without changing any payout.

**Verify**

- A set made to hold too many one-short losses, with the same payouts, is flagged. A set drawn plainly from the reels is not.
- For a generation run of a game with trigger symbols, kept as a test fixture, the rates equal figures calculated independently from its stored spins and weights.
- A rate that lies more than 10% above the reels but within chance raises no warning.

### Slice 4: Trial: what does optimizing for moments cost?

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 1

**Outcome** A short report says, for three real games, what the existing optimizer gives up to reach a different anticipation rate, and which limits it needs. No member sees a change, and nothing is saved in a game.

The slice covers:

- The exact anticipation and one-short rates as extra terms of the optimizer's loss, behind a trial command. They come from each reel's stops, so they need no sampling.
- Three games of different kinds, each with anticipation one step more often and one step less often, against a control run that keeps today's rate. Reels may grow longer, because more stops gave better results in the check above.
- For each: return, hits, wins above the bet, win-size bands with the feature included, the spread of payouts, each symbol's share and hit rate, the odds of every award, the longest stack of equal symbols, and how often a spin with anticipation also has a line win.
- Limits written down before the runs: when is it still the same game?

**Verify** The report can be repeated from fixed seeds, the control runs show how much the search itself moves, and a second evaluator confirms the final reels.

### Slice 5: Goals

- **Status:** proposed
- **Merge:** after testing
- **Depends on:** Slice 1, Slice 4
- **Gates:** the owner has approved a mockup
- **Risk:** data
- **Touches:** `libs/emotiona/contract/src/**`, `apps/emotiona/api/src/**`, `apps/emotiona/studio/src/targets/**`, `apps/emotiona/studio/src/analysis/**`, `apps/emotiona/studio/src/model/**`

**Outcome** A designer can say "anticipation about once in 15 spins" and "one short at most once in 10". Studio shows how far the game is from each goal. Nothing changes the reels.

The slice covers:

- The kinds of goals that the trial showed to be reachable, such as how often anticipation comes and how often it ends in the feature. One short gets an upper limit only (decision 7). Quiet stretches are shown, not set, because they follow from the other rates.
- Before saving, a check of the goals against the feature rate. When they cannot hold together, Studio names the two that conflict.
- Goals are optional. Games saved before open unchanged and keep their snapshot identity.

**Verify**

- Games saved before this slice open, save and export byte-identically when no goal is set.
- Undo, redo, save and reopen keep the goals.
- Two goals that contradict each other are reported as such, and two that do not are not.

### Slice 6: Optimize for moments

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 3, Slice 5
- **Gates:** the owner has read the report of Slice 4 and wants this, and approved a mockup
- **Touches:** `libs/emotiona/contract/src/optimization/**`, `apps/emotiona/api/src/jobs/**`, `apps/emotiona/studio/src/optimize/**`, `apps/emotiona/studio/src/fit/**`

**Outcome** Optimize changes the reels to reach the goals, while return and hit rate stay within their targets.

**Changes for members** Optimize shows the moments beside return and hit rate, before and after.

The slice covers:

- Guards that reject a candidate, with the limits from Slice 4: an award that can no longer be won or becomes much rarer, a symbol whose share of the return moves too far, or a stack that grows too long.
- A plain before-and-after list of everything the trial showed can move, not only the goals.
- Only the reels change. Moments are never an input to the choice or the weights of stored spins (decision 6).

**Verify**

- With no goals set, the optimizer gives the same candidates for the same seeds as before.
- A candidate that meets the goals but makes an award impossible is rejected.
- The finished-set check from Slice 3 passes for a game optimized this way.

## Considered and set aside

- **Reaching moment goals by weighting stored spins.** This is the quick way, because the payouts would stay exact. But players would see more exciting losses than the reels give.
- **A goal for one-short spins.** See decision 7.
- **How long anticipation lasts and how it looks.** That belongs to the player that shows the game. Emotiona says where it happens. Passing that along in an export needs its own plan with the player's side.
- **Anticipation that belongs to one game,** such as a star on the winning line, a pounce or a counter that fills up. Each needs its own exact rule. They follow when Slice 1 has proven itself on trigger symbols.
- **Moments with no math at all,** such as a host that looks around. They are not in the math file, so there is nothing to count here.

## Risks

- A page of numbers may not help a designer. Slice 1 is small enough to find out first, and nothing later starts without the owner's answer.
- Optimizing may cost more than it gives. One game says it need not, and Slice 4 finds out for others before a goal is ever saved in a game.
- A warning limit that is too tight would cry wolf. Slice 3 sets it on finished games.
