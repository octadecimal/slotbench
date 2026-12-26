import { describe, expect, it } from "vitest";
import { openStandIn } from "../stand-in/index.ts";

const pick = {
  at: { link: "frontend/children/button", name: "face" },
  title: "Face",
};
const lamp = {
  kind: "module",
  path: "frontend/children/meter//children/lamp/",
} as const;

describe("the selection", () => {
  it("starts with the game and reads the same object until it changes", async () => {
    const { studio } = await openStandIn();
    const first = studio.selection.read();
    expect(first).toEqual({ selected: { kind: "game" } });

    expect(studio.selection.read()).toBe(first);

    studio.selection.select(lamp);
    expect(studio.selection.read()).toEqual({ selected: lamp });
  });

  it("opens a target, also the one that is selected", async () => {
    const { studio } = await openStandIn();
    studio.selection.open(lamp);
    const first = studio.selection.read();
    expect(first).toEqual({ selected: lamp, opened: lamp });

    studio.selection.open(lamp);

    expect(studio.selection.read().opened).not.toBe(first.opened);
  });

  it("can open only what a view shows", async () => {
    const { studio } = await openStandIn({
      canOpen: ({ kind }) => kind === "module",
    });

    expect(studio.selection.canOpen(lamp)).toBe(true);
    expect(studio.selection.canOpen({ kind: "math" })).toBe(false);
  });

  it("answers a pick with an element and selects what was before", async () => {
    const { studio } = await openStandIn();
    studio.selection.select(lamp);
    studio.selection.startPick(pick);

    studio.selection.select({ kind: "math" });
    studio.selection.open({ kind: "scenes" });
    expect(studio.selection.read()).toEqual({ selected: lamp, pick });

    studio.selection.select({
      kind: "element",
      scene: "main",
      element: "spare",
    });

    expect(studio.selection.read()).toEqual({ selected: lamp });
    expect(studio.document.read().game.frontend.children).toMatchObject({
      button: { references: { face: { scene: "main", element: "spare" } } },
    });
    expect(studio.document.read().canUndo).toBe(true);
  });

  it("goes on waiting when the element cannot be taken", async () => {
    const { studio } = await openStandIn();
    studio.selection.startPick(pick);

    studio.selection.open({
      kind: "element",
      scene: "main",
      element: "nowhere",
    });

    expect(studio.selection.read().pick).toEqual(pick);
    expect(studio.document.read().canUndo).toBe(false);
  });

  it("can give up a pick", async () => {
    const { studio } = await openStandIn();
    studio.selection.startPick(pick);

    studio.selection.cancelPick();

    expect(studio.selection.read()).toEqual({ selected: { kind: "game" } });
  });

  it("tells of the same target when it is selected again", async () => {
    const { studio } = await openStandIn();
    studio.selection.select(lamp);
    const first = studio.selection.read();
    let told = 0;
    studio.selection.subscribe(() => told++);

    studio.selection.select(lamp);

    expect(told).toBe(1);
    expect(studio.selection.read().selected).toEqual(first.selected);
    expect(studio.selection.read().selected).not.toBe(first.selected);
  });

  it("opens the problems and keeps what is selected", async () => {
    const { studio } = await openStandIn();
    studio.selection.select(lamp);

    studio.selection.open({ kind: "problems" });

    expect(studio.selection.read()).toEqual({
      selected: lamp,
      opened: { kind: "problems" },
    });
  });

  it("keeps what a listener of the document selects while a pick is answered", async () => {
    const { studio } = await openStandIn();
    studio.selection.startPick(pick);
    studio.document.subscribe(() => {
      studio.selection.select(lamp);
    });

    studio.selection.select({
      kind: "element",
      scene: "main",
      element: "spare",
    });

    expect(studio.selection.read()).toEqual({ selected: lamp });
  });

  it("keeps a pick that a listener of the document starts", async () => {
    const { studio } = await openStandIn();
    const next = { ...pick, title: "Next" };
    studio.selection.startPick(pick);
    studio.document.subscribe(() => {
      studio.selection.startPick(next);
    });

    studio.selection.select({
      kind: "element",
      scene: "main",
      element: "spare",
    });

    expect(studio.selection.read().pick).toEqual(next);
  });

  it("selects a target that no view can show, and leaves what is opened", async () => {
    const { studio } = await openStandIn({
      canOpen: ({ kind }) => kind === "module",
    });
    studio.selection.open(lamp);
    const { opened } = studio.selection.read();

    studio.selection.open({ kind: "math" });

    expect(studio.selection.read().selected).toEqual({ kind: "math" });
    expect(studio.selection.read().opened).toBe(opened);
  });
});
