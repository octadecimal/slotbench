import {
  systemDescriptorSchema,
  type ReferenceTarget,
  type SystemContract,
} from "../../../contract/index.ts";

/** What a module does about presses on its element. */
export interface PressListener {
  /** A press is under way on it, or is no longer. For the look alone. */
  held(is: boolean): void;
  /**
   * It was pressed: the press started and ended on it. Comes after `held(false)`, and
   * also from a key or a screen reader, with no `held` before it.
   */
  pressed(): void;
}

export interface PressableState {
  /** In the player's language, for whoever does not see the element. */
  readonly name: string;
  /** Whether it can be pressed. */
  readonly on: boolean;
}

export interface Pressable {
  /**
   * Says what it is from now on. A press under way is dropped, also when nothing
   * changes, because it was meant for what the element was before.
   */
  set(state: PressableState): void;
}

/** The input as a module sees it. */
export interface Input {
  /**
   * Makes an element one that can be pressed. It is off until it is set. Where several
   * are under the pointer, a press goes to the one in front, or to none if that is off.
   */
  watch(element: ReferenceTarget, listener: PressListener): Pressable;
}

export const input: SystemContract<Input> = {
  descriptor: systemDescriptorSchema.parse({
    name: "input",
    about: "Presses on elements for modules, and the keys of no one module.",
    triggers: {
      skip: {
        about: "Passes on that a press means skip. The app ends the round.",
        finishes: "skipPressed",
      },
    },
    events: {
      spinPressed: { about: "Space was pressed." },
      betChosen: {
        about: "The player chose a bet on the page.",
        with: { choice: { type: "money" } },
      },
      skipPressed: { about: "The player wants to see the end of the round." },
    },
  }),
};
