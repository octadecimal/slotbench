/**
 * A screen reader's click can have a count and no pointer. Where a click does not say
 * what pointer made it, the count tells.
 */
export const fromPointer = (click: MouseEvent) =>
  "pointerType" in click ? click.pointerType !== "" : click.detail > 0;

/** So that the next Space goes to the game, and not to the control that has the focus. */
export function giveKeysBack(page: Document) {
  const focused = page.activeElement;
  if (focused instanceof HTMLElement && focused !== page.body) focused.blur();
}
