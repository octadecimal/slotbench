import type { ReferenceTarget } from "../../../contract/index.ts";
import type { StageElement, StagePart } from "./contract.ts";

/** Finds elements by scene and id, as `Stage.element` promises. */
export function elementFinder<Element extends StageElement>(
  scenes: ReadonlyMap<string, ReadonlyMap<string, Element>>,
) {
  function element(reference: ReferenceTarget): Element;
  function element(reference: ReferenceTarget | undefined): Element | undefined;
  function element(reference: ReferenceTarget | undefined) {
    if (!reference) return undefined;
    if (!("element" in reference)) {
      throw new Error(`"${reference.sound}" is a sound, not an element.`);
    }
    const found = scenes.get(reference.scene)?.get(reference.element);
    if (found) return found;
    throw new Error(
      `The scene "${reference.scene}" has no element "${reference.element}".`,
    );
  }
  return element;
}

export function reelOf<Reel extends StagePart>(
  element: string,
  reels: readonly Reel[],
  column: number,
): Reel {
  const reel = reels[column];
  if (reel) return reel;
  throw new Error(`The element "${element}" has no reel ${column}.`);
}

/** What writing to a node throws after it was removed. */
export function removed(what: "text" | "drawing" | "symbol" | "tall picture") {
  return new Error(`The ${what} was removed.`);
}
