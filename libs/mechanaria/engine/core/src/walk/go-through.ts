import type { Json } from "../contract/index.ts";
import type { Steps } from "../orchestration/index.ts";

/**
 * Goes through steps in no time, for a jump. Fields are set, and what a group's own
 * trigger sets is too. Replayable display changes are applied without events.
 * Nothing is waited for, so no event ever carries anything.
 */
export function goThrough(
  steps: Steps,
  write: (field: string, value: Json) => void,
): void {
  for (const step of steps) {
    switch (step.do) {
      case "set":
        write(step.field, step.value);
        break;
      case "call":
        if (step.inside) goThrough(step.inside.steps(), write);
        else step.running.replay?.apply(step.trigger, step.data);
        break;
      case "together":
        for (const branch of step.branches) goThrough(branch, write);
        break;
      case "first-of": {
        // In no time, the first branch ends before the others start.
        const [first] = step.branches;
        if (first) goThrough(first, write);
        break;
      }
      case "hear":
      case "wait":
        break;
    }
  }
}
