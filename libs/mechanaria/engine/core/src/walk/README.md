# From a recorded round to the screen

`createEngine` runs a frontend graph. It is the only thing that moves the lifecycle and the cursor and that writes the engine's model fields. The app tells it what the server said. It sends nothing itself.

| What happened                                                | The app calls                            |
| ------------------------------------------------------------ | ---------------------------------------- |
| A session started, or was resumed                            | `start(session)`                         |
| A spin is being sent                                         | `wait()`                                 |
| The round may be long in coming                              | `rest()`                                 |
| The answer to it came, of any outcome                        | `present(answer)`                        |
| No answer will come                                          | `giveUp()`                               |
| After a reload, the last round is the one that was asked for | `resumeAt(lastRound)`                    |
| The player skips                                             | `skip()`                                 |
| An editor shows a step                                       | `jumpTo(step)`, then `walkOn()` to go on |
| The game closes                                              | `stop()`                                 |

These are the rules that the plan leaves open. The tests beside this file cover each one.

## The lifecycle

- A model field, `lifecycle`, says where it is. `lifecycleMap` in `game-check` lists where it can go from there.
- Each call is done at once. One that comes from inside another, such as from a module that hears of a change, is done right after it.
- A call that interrupts a round, such as another round or a spin, first sets every field as it is at the round's end, so that its answers have set all they set. The lifecycle goes straight to the state of the new call. A round that interrupts another goes on `presenting`, and is not `idle` in between.
- The engine enters `idle` when everything that belongs to it is in the model. So whatever hears of `idle` can read the balance and the rules, and send the next spin.
- The engine keeps the shortest spin time of the rules, because it alone knows when a round ends. The time runs from `wait()`. A round that ends or is skipped before it is over shows its end and goes on presenting until then. The time belongs to the round of that `wait()`, also while its answer is pending. A round that no `wait()` came before, as after a reload, has none.

## The press

`wait()` starts what a spin starts with before anything is known of the round, so the reels roll with the press and not with the server's answer.

- What answers `spin-started` starts at once. That event carries nothing. Its answers run before the round is there, so they read nothing of it, and they claim no events.
- The last win leaves at the press too: `shown.win` is 0 from then on, and a highlight that is still leaving does so while the reels turn.
- What answers `round-started` runs once the round is there, because it may read it. The walk then takes the running answers to `spin-started` on, and does not start them again.
- A spin that ends without a round, as a refused one, brings what rolls to rest on the grid that is shown. Each module that goes on until it is told otherwise does that in its own way, in `rest()`.
- `rest()` of the engine does the same while the round is still waited for, as while the connection is lost. A round that comes then is walked from its start.
- A jump back to the start of the round puts there what was there before the press.

## Shown values

- The whole round is in the model from its start: the settled values, and the events with their amounts in minor units. So an answer can read ahead.
- The cursor counts the events that have been shown. It passes an event when all its answers have finished, together with those that they claim.
- `shown.win` is the running total of the last event that the cursor passed.
- `shown.balance` is the settled balance without the part of the win that is not shown yet. The bet leaves it when the round starts, and not before, because until the answer comes nobody knows that it was taken. Each win arrives when the cursor passes its event. It is never more than the settled balance.
- Blocks set the fields that the game declares.

## Jumps

- A jump and a walk take the same steps in the same order. In a jump no trigger is called, a wait is over at once, and an event that a block waits for is taken as come. Fields are set and conditions decide as always. A group's own trigger is gone through, because its answers may set fields.
- A jump puts the fields that the answers to the round may set back to what they were when the round came. It leaves every other field alone, such as one that a press sets. Then it goes from the first event to the step, and draws every system and module once, after all fields are set. A jump to the end is `idle` before it draws. While spin time is left, it draws in `presenting`, and `idle` comes later.
- A jump holds at its step. A step inside claimed events goes on to the end of them. A jump to the last step ends the round.
- `into` keeps nothing in a jump, because no event carries anything. The field stays as it was before the round.
- `first-of` takes its first branch. When nothing takes time, that one ends before the others start. The other branches set nothing.
- What a module's event starts is outside the round, so a jump does not start it. What such an orchestration sets on the way of a walk, a jump does not set.
- [Rules 55 to 57](../../schemas/RULES.md) name the ways in which a jump could end with another model than the walk. The game check warns of each. In a game without these warnings the two end the same, and a test compares them for many made-up games.

## Stopping

- `stop()` first stops listening to every module and system, and then draws each once. So nothing that they announce while they are drawn starts anything.

## When something fails

- `report` hears of it, and the round goes on or ends. The player is never held.
- When an answer fails, the engine jumps to the end of the round.
- In a jump, the event whose answer fails is passed all the same.
- A settled balance that is less than the win is reported. The balance then starts at 0 and stops at the settled one.
- When shown and settled differ at the end, that is reported, and shown becomes settled.
- A round that cannot be turned into minor units is not shown. Its balance is, and the engine is idle.
- A trigger that never finishes holds the walk. A skip still ends the round.
