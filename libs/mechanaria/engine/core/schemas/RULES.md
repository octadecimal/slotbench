# Schemas, samples and rules

The JSON Schema files here are written from the Zod schemas in `src/contract`, `src/document` and, for the asset manifest, `src/systems/frontend/assets`. Another language can check the same documents with these files, the rules below and the samples.

The [Label sample](samples/valid/frontend/modules/label.json) has optional settings for the word and its value. Set `size` in scene pixels and `color` as a six-digit hex color. Zero size and an empty color use the Label's original styles.

| Schema                       | Describes                             |
| ---------------------------- | ------------------------------------- |
| [module](module.schema.json) | A module's `descriptor.json`          |
| [system](system.schema.json) | What a system offers orchestrations   |
| [group](group.schema.json)   | A library group's `group.json`        |
| [game](game.schema.json)     | A game document                       |
| [assets](assets.schema.json) | Which file holds each image and sound |

## Wire messages

These cross between the two apps. Money is a string of digits in whole minor units of the session's currency. A recorded round is the exception: it crosses exactly as the math wrote it, in millionths of the wager.

| Schema                                           | Sent by | Describes                                                                   |
| ------------------------------------------------ | ------- | --------------------------------------------------------------------------- |
| [game-fingerprint](game-fingerprint.schema.json) | Server  | Which game the server will play                                             |
| [session-start](session-start.schema.json)       | Client  | Starts a session, or resumes the one it names                               |
| [session](session.schema.json)                   | Server  | The answer: the session, its balance, currency, language, rules, last round |
| [spin-request](spin-request.schema.json)         | Client  | A bet, under a request id that is safe to send again                        |
| [round-answer](round-answer.schema.json)         | Server  | A round that is `settled`, `pending`, `refused` (no debit) or `voided`      |
| [recorded-round](recorded-round.schema.json)     | Server  | The round inside a settled answer                                           |
| [error](error.schema.json)                       | Server  | Why a message got no other answer                                           |

[math-facts](math-facts.schema.json) is what the core knows of a math package. It does not cross between the apps.

## Rules

A JSON Schema cannot express these. Each has at least one sample in `samples/invalid`, named after its number.

1. The event that finishes a trigger is one of the events that the module or system publishes.
2. A value fits its type. This covers a setting, the start of a field, a fixed value that a block passes or sets, and the field that a setting follows. A block keeps what an event carries only in a `data` field.
3. A reference to a scene element names the part under `root` that it takes by default. `root` names none, and it is there when any other element is.
4. A placeholder sound fills a sound reference of its module.
5. A name means one thing. A child is not called `self` and has no system's name. The item of a `for-each` is not called `event` or `claimed`, and has neither an outer item's name nor the first word of a field. No field is called `event` or `claimed`, or starts with either word.
6. A target, a trigger and an event exist, and the orchestration can reach them. It reaches the children and the triggers of its own group, whatever those children expose, and the systems of its side.
7. A call passes every parameter that the trigger needs, and no other.
8. A call that keeps what the finishing event carries also waits for it.
9. A field that is read, set or followed is declared by the engine, the game, a group or a module. A path starts with such a field, `event`, `claimed` or an item. `claimed` needs a `claims` list. A path goes on below a field or a parameter only inside `data`, or to the `scene` or `element` of an element. An orchestration that a `run` block names reads only what the caller's `event` carries, and never `claimed`. This goes on through every `run` that it leads to.
10. Blocks never set a field that the engine declares.
11. There is one model. A field that is declared twice has the same type and start both times, whatever the order of names in the start, and is never one of the engine's.
12. Nothing leads back to itself. A `run` block names an orchestration of the same group, and its chain never returns to where it began. Neither does a chain of library groups that link to each other.
13. A link names a library of its side's registry, at the version that is registered.
14. A link changes only what exists: a setting that the library shows, a reference of the right kind, and an orchestration of the group itself. It sets each setting once, also when the library shows one under two names.
15. A group exposes only what its children have. Each trigger and event it shows has a name of its own, and it names an event of a child once. Exposing a trigger also exposes the event that finishes it, under the name the group gives that event or else its own.
16. An orchestration of the group answers each of the group's own triggers.
17. The orchestrations of a locked group cannot be replaced.
18. The scenes, elements and sounds that a game names are in its document. This covers a reference, a call, a block that sets a field, and the start of a field, also inside a linked library group. The references that a library group sets itself are left out, because a link can replace them. They count once the graph has followed every link. Each element that a module is given is then also in the tree of its scene.
19. The events of a recorded round are numbered from 0 in order. The first is `round-started`, the last is `round-completed`, and no other event is either.
20. The running total of each event is the one before it plus its delta, starting from 0. The round's total is that of its last event. Only an `award-applied` has a delta above 0.
21. An `award-applied` names an accepted candidate of the last `win-rules-evaluated` before it, and no other award names the same one of that list. Its `requested` is that candidate's amount, and more than 0. Its delta is `requested`, or what is left under the round's cap when that is less.
22. The bet levels go from the lowest to the highest, and none is there twice.
23. The bet of a settled round turns every amount of its events into whole minor units. An amount in minor units is the recorded amount times the bet, divided by the wager.
24. An evaluator 8 round and its `round-started` event carry matching `dimensions`, and an evaluator 4 round carries none; every grid and position fits those dimensions (or 5 by 3 for evaluator 4). A `grid-transformed` event is a fall (`cascade`) or an opening (`expand`), and a round does not hold both. A fall follows an accepted win whose awards are all applied, starts from the standing grid, removes exactly the accepted wins' cells so remaining symbols stay in order at the bottom, records `positions` as the changed cells, names one unused earlier `drawn` event per removed cell in `drawSequences`, and is followed by `win-rules-evaluated`. An opening comes once, after `grid-revealed` and before the first `win-rules-evaluated`: it starts from the grid that landed, every reel that has one symbol is filled with it from top to bottom and every other reel stays, `positions` are the cells whose symbol differs, it names no draws, and exactly one `win-rules-evaluated` follows. When nothing differs, some symbol fills every reel that has it.

This one needs the scenes too, and what it finds is a warning. The game still runs.

30. A reference is set. An element that is not takes the part that its descriptor names: the nearest one of that name under the module's root. It stays unset when there is no such part, when two are as near, or when the root is not set. An optional one with no such part under its root is not reported. A sound that is not set stays unset, and an optional one is not reported.

These need the math facts, and the scenes with their grid. They are the game check, which runs before the game does. Rule 50 is for either graph, and the rest are for the frontend.

50. The math is the one whose identity the game pins.
51. Each kind of event that the math records has an answer, or is answered with nothing. A claim is not an answer, because an event of the kind may come where no claim reaches it.
52. A symbol that a condition compares with a recorded one is in the math.
53. Each scene of the game has as many reels and rows as the math.

What the game check finds by these is a warning.

54. A look comes from the scene, and not from code. An entry of `drawnByCode` with `forEachSymbol` naming an element reference warns once for each symbol of the math without a picture in that reference's scene, and is silent when none is missing.
55. An answer to the round does not read a field that keeps what an event carried. A jump to a step of the round has no such event.
56. The branches of a `first-of` set the same fields to the same values, or none. A jump takes the first branch.
57. What runs at the same time does not set the same field, or read what the other sets. This covers the branches of a `together`, the answers to one event in one phase, the answers to one trigger of a group in one phase, and a group's trigger that nothing waits for.

## Where a problem is

A library group is checked again in every document that links to it, because only the document has the scenes, the sounds and the other libraries. The document holds no more of the library than its link, so a problem inside is reported at the outermost link's `library`. The message says where inside. Rules 30 and 51 to 57 keep the way inside in the place, as in `frontend/children/reelSet/orchestrations/spin`. The link can set a reference there, and replace an orchestration of the group itself.

`check` refuses a key called `__proto__` at any depth, also in `data`, because JavaScript loses it. The JSON Schema refuses it too, by a pattern. A Zod schema that parses by itself drops the key without a word, so outside input always goes through `check`.

`check` also refuses a list or an object that is 200 or more steps down in the document. The JSON Schema does not say this.

## What an orchestration reads

- A condition reads the model and what started the orchestration, which is `event`, `claimed` and the items of the loops around it. It never asks a module.
- `run` passes `event` on to the orchestration that it names. It does not pass `claimed` or items.

## Samples

- `samples/valid` holds draft descriptors of the systems, modules and groups of the first library, by side, and two games. `pocket-lines` uses the drafts as the demo will. `every-part` uses the parts of the format that the demo does not.
- The drafts are not the final names. The slice that builds a library replaces its draft with the real descriptor. `valid/frontend/fields/engine.json` holds the model fields that the engine declares. It is written from `src/engine`.
- `samples/valid/wire/<schema>` holds wire messages and math facts. The two rounds under `recorded-round` are copies of the Pocket Lines sample rounds, and a test of the game's library keeps them equal.
- `samples/invalid/<schema>` holds documents that fail for one reason. `fails` gives the rule, or `schema`, and where. `why` gives the reason in words. The group and module samples are checked with the valid samples of their side. A game with `scenes` beside it is checked with those scenes: the tree of each, as `id`, `name` and `children`. One with `math` beside it too goes through the whole game check, and its scenes have a `grid`.

After a change to a schema, run this in `libs/mechanaria/engine/core` to write the files again, and commit them:

```sh
corepack pnpm exec vitest run --update
```
