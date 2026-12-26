import type { StudioDocument } from "../document/index.ts";
import type { Selection, SelectionState, Target } from "../selection/index.ts";
import { createStore } from "../store/index.ts";

export function createSelection(
  document: StudioDocument,
  canOpen: (target: Target) => boolean,
): Selection {
  const state = createStore<SelectionState>({ selected: { kind: "game" } });
  // While the document takes an answer, its listeners select as at any other time.
  let answering = false;

  /** While a pick waits, only an element counts. It answers the pick. */
  const answered = (target: Target): boolean => {
    const { pick } = state.read();
    if (!pick || answering) return false;
    if (target.kind === "element") {
      answering = true;
      let taken: boolean;
      try {
        taken =
          document.run({
            command: "set-reference",
            at: pick.at,
            target: { scene: target.scene, element: target.element },
          }).length === 0;
      } finally {
        answering = false;
      }
      // Read again, to keep what a listener did meanwhile. One that cannot be taken
      // leaves the pick waiting for another.
      const { pick: waiting, ...now } = state.read();
      if (taken && waiting === pick) state.set(now);
    }
    return true;
  };

  // The same again is told too: it was pressed, and its panel may be hidden.
  const select = (target: Target) => {
    state.set({ ...state.read(), selected: { ...target } });
  };

  return {
    read: state.read,
    subscribe: state.subscribe,
    select(target) {
      if (!answered(target)) select(target);
    },
    open(target) {
      if (answered(target)) return;
      // The list of problems is about the whole game. What is selected stays.
      const selected =
        target.kind === "problems" ? state.read().selected : target;
      if (!canOpen(target)) {
        select(selected);
        return;
      }
      // A new object each time, so that the view comes to the front again.
      state.set({ ...state.read(), selected, opened: { ...target } });
    },
    canOpen,
    startPick(pick) {
      state.set({ ...state.read(), pick });
    },
    cancelPick() {
      const { pick, ...rest } = state.read();
      if (pick) state.set(rest);
    },
  };
}
