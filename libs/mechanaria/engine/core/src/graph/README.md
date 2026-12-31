# From a game document to a running graph

`buildGraph` checks one side of a game document, makes its modules and gives back one running graph. `resolveGraph` does the first half alone, as plain data, for a check that runs nothing.

These are the rules that the documents do not say. The tests beside this file cover each one.

## Links and references

- A setting or a reference has the value of the outermost link that sets it, then that of the links inside, then the default.
- A reference that is not set takes the nearest part of its name under the module's root. Rule 30 of [the rules](../../schemas/RULES.md) says when it stays unset and when that is a warning. The module skips that part.
- A reference that counts, whichever link sets it, names a sound or a scene of the game, and an element that is in the scene's tree. Anything else is a problem, so the graph does not run. What an outer link replaces does not matter. The scenes of a game are pinned, so waiting does not help, and a stage has nothing to give the module.
- A problem inside a library is reported at the document's link, as [the rules](../../schemas/RULES.md#where-a-problem-is) say.
- A warning says where the document can set the reference. That is its outermost link, as in `frontend/children/winPresentation/references/counter.root`.

## Words

- A word comes from the text table in the session's language, exactly as the session names it. `en-US` does not take the words of `en`.
- A word that the language does not have is shown by its key, and `report` hears of it once.
- Before the session starts, no word is missing.

## Groups

- A group's orchestrations reach its own children, what those expose, and the systems. Nothing else is in their scope.
- A group has the interface of a module: it calls, tells events and snaps. A run goes past that interface to the child itself, as [the rules for running](../orchestration/README.md#groups) say.
- A group's own trigger is finished when everything in the group that answers it is. The event that says so carries nothing.
- A snap of the graph draws every system and every module once, together with what a run that it stops had left to draw. So a sound that a finished run left playing ends there too. Nothing may depend on their order. When what comes first in a snap fails, all is drawn from the model as it is then, and the failure goes to the caller.
- A snap of a group draws every module inside it, and cuts its triggers short. A module that a run still has a trigger going on is drawn when that trigger is done.
- Two links to one library are two groups. They share only the model, and so any field that both show or set.

## Answers

- Answers run in three phases: before, main and after. Those in one phase start in order, the outer groups first, and run together. The next phase waits for all of them.
- This holds for a recorded event, for an event of a module or a system, and for a group's own trigger.
- All answers to one event are one run. When one fails, the others stop and the run fails. A cancel stops all of them.
- An answer claims the events of its kinds that follow directly. `claimed` is the largest number that any answer claims, and the walk goes on after those.
- An event of a module or a system that comes again starts its answers again, also while the first are still running.

## Stopping

- `stop` ends every run, then snaps every system and every module once, and leaves no listener on a module, a system or the model.
- As nothing may depend on the order of those snaps, a system's snap undoes only what its own triggers did, and not what a module drew through it.
- A module cannot be told that it is stopped. What it asked of a system itself, such as a call on each frame, ends only with the system. So a graph has systems of its own, and the app lets go of both together.
