# What is wrong with a game, before it runs

`gameCheck` looks at one graph of a game document with the math facts and the scenes. It gives every error and every warning at once, each with its rule in [the rules](../../schemas/RULES.md) and its place in the document. It runs nothing and never throws.

`modeMap` gives the top of a game's behavior as plain data: the lifecycle, what answers each event in each mode, and what starts outside the round.

- Each side checks its own graph, because no library has the descriptors of both. The backend graph is held only to the math's identity and the rules for documents.
- A place inside a library group goes on from the link in the document. `frontend/children/reelSet/orchestrations/spin/do/0` is the first block of an orchestration that the link could replace. Deeper inside, the name has its path, as in `orchestrations/inner.spin`.
- When a link leads to no library, or to itself, nothing is said of events without an answer. What is missing may be what answers them.
- A claim is not an answer. An event that is claimed only sometimes needs an answer of its own, or "answer with nothing".
- A condition names a symbol when it compares a fixed text with `symbolId` or with a cell of `columns` in a recorded event. A symbol anywhere else cannot be told from other text, so it is not checked.
- A look that several modules draw is one warning.
- The math facts do not say which events occur in which mode, so every mode has all of them.
- `quietFallProblems` is apart, because it needs the recorded rounds: a game whose symbols fall cannot ask for `amount`. It asks the resolved win highlight for its value and names the place where the author can change it. The folder reader asks it with the rounds of the math package, and the studio with its sample rounds, which are all it has.
