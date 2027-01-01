import { expect, it } from "vitest";
import type { Data } from "../../../contract/index.ts";
import { samplesIn } from "../../../document/samples.test-support.ts";
import { systemDescriptorSchema } from "../../../contract/index.ts";
import { createStandInClock } from "../../clock/index.ts";
import { createStandInStage, elementFinder, runStage, stage } from "./index.ts";

const button = { scene: "table", element: "button" };
const cells = { scene: "table", element: "cells" };

function setUp() {
  const clock = createStandInClock();
  const table = {
    looks: ["bonus"],
    elements: {
      button: { x: 100, y: 200, width: 80, height: 40 },
      cells: { x: 0, y: 0, width: 300, height: 150 },
      note: { x: 0, y: 0, width: 10, height: 10, visible: false },
    },
    reels: {
      element: "cells",
      opening: { x: 0, y: 0, width: 300, height: 150 },
      columns: 3,
      rows: 2,
    },
  };
  const portrait = {
    elements: {
      ...table.elements,
      button: { x: 200, y: 100, width: 40, height: 80, visible: false },
      note: { x: 0, y: 0, width: 20, height: 20, visible: true },
    },
  };
  const standIn = createStandInStage(
    clock.system,
    { table: { ...table, portrait }, end: table },
    ["table"],
  );
  const heard: [string, Data][] = [];
  standIn.running.listen((event, data) => heard.push([event, data]));
  const pose = () => standIn.system.element(button).pose;
  return { clock, ...standIn, standIn, heard, pose };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

it("turns the stand-in's reel grid, attached symbols, and roll together", () => {
  const clock = createStandInClock();
  const opening = { x: 0, y: 0, width: 100, height: 90 };
  const taller = { ...opening, height: 112.5 };
  const standIn = createStandInStage(
    clock.system,
    {
      table: {
        elements: { cells: opening },
        reels: {
          element: "cells",
          opening,
          columns: 1,
          rows: 3,
          symbols: ["one"],
        },
        portrait: { elements: { cells: taller }, reelOpening: taller },
      },
    },
    ["table"],
  );
  const area = standIn.system.element(cells);
  const reel = area.reel(0);
  const last = area.grid.cells[0]![2]!;
  const symbol = reel.attachSymbol(
    { x: last.x + last.width / 2, y: last.y + last.height / 2 },
    2,
  );
  symbol.show("one");
  reel.roll(15, { distance: 0.5, blur: 1 });
  standIn.turn(true);
  expect(area.grid.opening.height).toBe(112.5);
  expect(reel.pose.y).toBe(18.75);
  const next = area.grid.cells[0]![2]!;
  expect(standIn.attached(reel)).toContainEqual({
    center: { x: next.x + next.width / 2, y: next.y + next.height / 2 },
    symbol: "one",
  });
  standIn.turn(false);
  expect(area.grid.opening.height).toBe(90);
  expect(reel.pose.y).toBe(15);
});

it("switches a scene's look immediately and keeps it through snaps", async () => {
  const { running, heard } = setUp();
  const done = running.call("setLook", { scene: "table", look: "bonus" });
  expect(running.read("look", { scene: "table" })).toBe("bonus");
  await expect(done).resolves.toEqual({ scene: "table", look: "bonus" });
  expect(heard).toEqual([["lookSet", { scene: "table", look: "bonus" }]]);
  running.snap();
  expect(running.read("look", { scene: "table" })).toBe("bonus");
  expect(running.read("scenes")).toEqual(["table"]);
  await running.call("setLook", { scene: "table" });
  expect(running.read("look", { scene: "table" })).toBeNull();
});

it("finishes and reports an unknown look without changing the scene", async () => {
  const { running, heard } = setUp();
  const message = 'The scene "table" has no look "missing".';
  await expect(
    running.call("setLook", { scene: "table", look: "missing" }),
  ).resolves.toEqual({ scene: "table", look: "missing", problem: message });
  expect(heard).toEqual([
    ["lookSet", { scene: "table", look: "missing", problem: message }],
  ]);
  expect(running.read("look", { scene: "table" })).toBeNull();
});

it("changes a scene's look over time, counts the new look from the start, and handles reversal, snap and dispose", async () => {
  const calls: [string, string | undefined, number | undefined][] = [];
  const clock = createStandInClock();
  const standIn = createStandInStage(
    clock.system,
    {
      table: {
        looks: ["bonus"],
        elements: { button: { x: 0, y: 0, width: 20, height: 20 } },
      },
    },
    ["table"],
  );
  const stageWithHook = runStage({
    element: elementFinder(new Map([["table", new Map()]])),
    clock: clock.system,
    scenes: ["table"],
    onStage: ["table"],
    looks: new Map([["table", new Set(["bonus"])]]),
    arrange() {},
    showLook(scene, look, progress) {
      calls.push([scene, look, progress]);
    },
  });
  const heard: [string, Data][] = [];
  stageWithHook.running.listen((event, data) => heard.push([event, data]));

  // Already normal with no active transition: no clock listener and no showLook call.
  await stageWithHook.running.call("setLook", { scene: "table", ms: 600 });
  expect(clock.waiting()).toBe(0);
  expect(calls).toEqual([]);
  expect(heard).toEqual([["lookSet", { scene: "table" }]]);
  heard.length = 0;

  // Timed look in: read("look") updates immediately, finishes on the frame at/after 600 ms (608 ms on 16 ms clock).
  const toBonus = stageWithHook.running.call("setLook", {
    scene: "table",
    look: "bonus",
    ms: 600,
  });
  expect(stageWithHook.running.read("look", { scene: "table" })).toBe("bonus");
  expect(calls[0]).toEqual(["table", "bonus", 0]);
  expect(clock.waiting()).toBe(1);
  clock.advance(304);
  await settle();
  expect(heard).toEqual([]);
  expect(calls.at(-1)?.[2]).toBeGreaterThan(0);
  expect(calls.at(-1)?.[2]).toBeLessThan(1);
  clock.advance(304);
  await expect(toBonus).resolves.toEqual({ scene: "table", look: "bonus" });
  expect(calls.at(-1)).toEqual(["table", "bonus", 1]);
  expect(clock.waiting()).toBe(0);
  expect(heard).toEqual([["lookSet", { scene: "table", look: "bonus" }]]);
  heard.length = 0;

  // Reversal mid-transition resolves the first call and starts back from there.
  const back = stageWithHook.running.call("setLook", {
    scene: "table",
    ms: 600,
  });
  expect(stageWithHook.running.read("look", { scene: "table" })).toBeNull();
  clock.advance(208);
  const forward = stageWithHook.running.call("setLook", {
    scene: "table",
    look: "bonus",
    ms: 600,
  });
  await expect(back).resolves.toEqual({ scene: "table" });
  expect(stageWithHook.running.read("look", { scene: "table" })).toBe("bonus");
  clock.advance(608);
  await expect(forward).resolves.toEqual({ scene: "table", look: "bonus" });
  expect(clock.waiting()).toBe(0);
  heard.length = 0;

  // Snap mid-transition keeps target look, snaps visually at once, emits no lookSet, clears clock.
  void stageWithHook.running.call("setLook", { scene: "table", ms: 600 });
  expect(stageWithHook.running.read("look", { scene: "table" })).toBeNull();
  clock.advance(304);
  calls.length = 0;
  stageWithHook.running.snap();
  expect(stageWithHook.running.read("look", { scene: "table" })).toBeNull();
  expect(calls).toEqual([["table", undefined, undefined]]);
  expect(clock.waiting()).toBe(0);
  clock.advance(1000);
  await settle();
  expect(heard).toEqual([]);

  // Dispose mid-transition clears clock listener.
  void stageWithHook.running.call("setLook", {
    scene: "table",
    look: "bonus",
    ms: 600,
  });
  expect(clock.waiting()).toBe(1);
  stageWithHook.dispose?.();
  expect(clock.waiting()).toBe(0);

  // StandInStage snapshot reflects the new look from t = 0.
  const standInCall = standIn.running.call("setLook", {
    scene: "table",
    look: "bonus",
    ms: 600,
  });
  expect(standIn.snapshot().scenes["table"]?.look).toBe("bonus");
  clock.advance(608);
  await standInCall;
  expect(clock.waiting()).toBe(0);
});

it("turns every element before notifying and keeps a running pose", async () => {
  const { clock, standIn, running, system, heard } = setUp();
  const part = system.element(button);
  const note = system.element({ scene: "table", element: "note" });
  const reel = system.element(cells).reel(0);
  const rest = reel.rest;
  const seen: number[][] = [];
  const leave = part.onLayout(() =>
    seen.push([part.rest.width, part.grid.opening.x, note.rest.width]),
  );
  const reelSaw: number[] = [];
  const leaveReel = reel.onLayout(() => reelSaw.push(note.rest.width));
  const moved = running.call("move", {
    element: button,
    x: 20,
    y: 10,
    ms: 160,
  });
  const faded = running.call("fade", { element: button, to: 0.5, ms: 160 });
  clock.advance(80);
  standIn.turn(true);
  expect(seen).toEqual([[40, -220, 20]]);
  expect(reelSaw).toEqual([20]);
  expect(reel.rest).toBe(rest);
  expect(system.element(button)).toBe(part);
  expect(part.pose).toEqual({ x: 10, y: 5, opacity: 0.75, visible: false });
  expect(heard).toHaveLength(0);
  clock.advance(80);
  await Promise.all([moved, faded]);
  expect(part.pose).toEqual({ x: 20, y: 10, opacity: 0.5, visible: false });
  expect(heard.map(([event]) => event)).toEqual(["moved", "faded"]);
  standIn.turn(true);
  leave();
  leaveReel();
  standIn.turn(false);
  expect(seen).toHaveLength(1);
  expect(reelSaw).toEqual([20]);
});

it("follows layout visibility only until somebody shows or hides the element", async () => {
  const { standIn, running, system } = setUp();
  const part = system.element(button);
  standIn.turn(true);
  expect(part.visibleAtRest).toBe(false);
  expect(part.pose.visible).toBe(false);
  await running.call("hide", { element: button });
  standIn.turn(false);
  expect(part.pose.visible).toBe(false);
  await running.call("show", { element: button });
  standIn.turn(true);
  expect(part.pose.visible).toBe(true);
  running.snap();
  expect(part.pose.visible).toBe(false);
  standIn.turn(false);
  expect(part.pose.visible).toBe(true);
  part.show(false);
  running.snap();
  standIn.turn(true);
  standIn.turn(false);
  expect(part.pose.visible).toBe(false);
  await running.call("show", { element: button });
  part.show(false);
  running.snap();
  expect(part.pose.visible).toBe(false);
});

it("tells a listener once for each turn, also when it leaves and joins again", () => {
  const { standIn, system } = setUp();
  const part = system.element(button);
  let heard = 0;
  let leave = () => {};
  const listener = () => {
    heard++;
    leave();
    leave = part.onLayout(listener);
  };
  leave = part.onLayout(listener);
  standIn.turn(true);
  expect(heard).toBe(1);
  standIn.turn(false);
  expect(heard).toBe(2);
});

it("moves and scales the opening with its element, for all others", () => {
  const sign = { x: 0, y: 0, width: 20, height: 20 };
  const standIn = createStandInStage(createStandInClock().system, {
    table: {
      elements: { sign, cells: { x: 0, y: 0, width: 100, height: 50 } },
      portrait: {
        elements: { sign, cells: { x: 20, y: 200, width: 50, height: 25 } },
      },
      reels: {
        element: "cells",
        opening: { x: 10, y: 10, width: 80, height: 30 },
        columns: 2,
        rows: 1,
      },
    },
  });
  const opening = () =>
    standIn.system.element({ scene: "table", element: "sign" }).grid.opening;
  const ownGrid = standIn.system.element(cells).grid;
  // From the middle of the sign, which is at 10, 10.
  expect(opening()).toEqual({ x: 0, y: 0, width: 80, height: 30 });
  standIn.turn(true);
  expect(opening()).toEqual({ x: 15, y: 195, width: 40, height: 15 });
  expect(standIn.system.element(cells).grid).toBe(ownGrid);
});

it("uses its own descriptor as its sample", () => {
  const sample = samplesIn("valid/frontend/systems").find(
    ({ name }) => name === "stage",
  );
  expect(systemDescriptorSchema.parse(sample?.json)).toEqual(stage.descriptor);
});

it("moves an element over time, and says when it is there", async () => {
  const { clock, running, heard, pose } = setUp();
  const moved = running.call("move", {
    element: button,
    x: 40,
    y: -20,
    ms: 160,
  });
  clock.advance(80);
  expect(pose()).toMatchObject({ x: 20, y: -10 });
  await settle();
  expect(heard).toEqual([]);
  clock.advance(80);
  await expect(moved).resolves.toEqual({ element: button });
  expect(pose()).toMatchObject({ x: 40, y: -20 });
  expect(heard).toEqual([["moved", { element: button }]]);
  expect(clock.waiting()).toBe(0);
});

it("moves, fades, hides and shows at once when no time is given", async () => {
  const { running, pose } = setUp();
  await running.call("move", { element: button, x: 5, y: 6 });
  await running.call("fade", { element: button, to: 0.25 });
  await running.call("hide", { element: button });
  expect(pose()).toEqual({ x: 5, y: 6, opacity: 0.25, visible: false });
  await running.call("show", { element: button });
  expect(pose().visible).toBe(true);
});

it("ends a motion when another takes its place", async () => {
  const { clock, running, pose } = setUp();
  const first = running.call("move", {
    element: button,
    x: 100,
    y: 0,
    ms: 160,
  });
  const faded = running.call("fade", { element: button, to: 0, ms: 160 });
  clock.advance(80);
  const second = running.call("move", { element: button, x: 0, y: 0, ms: 160 });
  await first;
  expect(pose()).toMatchObject({ x: 50, opacity: 0.5 });
  clock.advance(80);
  expect(pose()).toMatchObject({ x: 25, opacity: 0 });
  await faded;
  clock.advance(80);
  await second;
  expect(pose()).toMatchObject({ x: 0 });
});

it("returns what its triggers changed to rest on a snap, and cuts motions short", async () => {
  const { clock, running, heard, pose } = setUp();
  void running.call("move", { element: button, x: 100, y: 0, ms: 160 });
  await running.call("fade", { element: button, to: 0.5 });
  await running.call("hide", { element: button });
  clock.advance(80);
  running.snap();
  const rest = { x: 0, y: 0, opacity: 1, visible: true };
  expect(pose()).toEqual(rest);
  clock.advance(1000);
  await settle();
  expect(pose()).toEqual(rest);
  expect(heard.map(([event]) => event)).toEqual(["faded", "elementHidden"]);
  expect(clock.waiting()).toBe(0);
});

it("leaves what a module placed where it is on a snap", async () => {
  const { running, system, pose } = setUp();
  const note = { scene: "table", element: "note" };
  const area = system.element(cells);
  area.move(7, 0);
  area.reel(1).move(0, 30);
  await running.call("move", { element: button, x: 100, y: 0 });
  // A module and a trigger may each change something else about one element.
  system.element(button).fade(0.5);
  await running.call("show", { element: note });
  expect(system.element(note).pose.visible).toBe(true);
  running.snap();
  expect(area.pose.x).toBe(7);
  expect(area.reel(1).pose.y).toBe(30);
  expect(pose()).toMatchObject({ x: 0, opacity: 0.5 });
  expect(system.element(note).pose.visible).toBe(false);
  // The trigger's move was undone, so this one is the module's.
  system.element(button).move(3, 0);
  running.snap();
  expect(pose()).toMatchObject({ x: 3 });
});

it("keeps the scenes in order, front first", async () => {
  const { running } = setUp();
  const scenes = () => running.read("scenes");
  expect(scenes()).toEqual(["table"]);
  await running.call("bringOn", { scene: "end" });
  expect(scenes()).toEqual(["end", "table"]);
  await running.call("reorder", { scene: "end", position: 1 });
  expect(scenes()).toEqual(["table", "end"]);
  running.snap();
  expect(scenes()).toEqual(["table", "end"]);
  await running.call("takeOff", { scene: "table" });
  await running.call("bringOn", { scene: "table", position: 1 });
  expect(scenes()).toEqual(["end", "table"]);
});

it("refuses scenes and elements that are not there", async () => {
  const { running, system } = setUp();
  const call = (trigger: string, data: Data) => running.call(trigger, data);
  await expect(call("bringOn", { scene: "moon" })).rejects.toThrow("moon");
  await expect(call("bringOn", { scene: "table" })).rejects.toThrow("already");
  await expect(call("takeOff", { scene: "end" })).rejects.toThrow("not on");
  await expect(
    call("hide", { element: { scene: "table", element: "lamp" } }),
  ).rejects.toThrow("lamp");
  expect(system.element(undefined)).toBeUndefined();
  expect(() => system.element({ sound: "chime" })).toThrow("chime");
  expect(() => system.element(button).reel(0)).toThrow("button");
  expect(() => system.element(cells).reel(3)).toThrow("3");
});

it("gives each element its size, and the reel area in its own coordinates", () => {
  const { system } = setUp();
  const element = system.element(button);
  expect(element.rest).toEqual({ x: -40, y: -20, width: 80, height: 40 });
  // The middle of the button is at 140, 220.
  expect(element.grid.opening).toEqual({
    x: -140,
    y: -220,
    width: 300,
    height: 150,
  });
  expect(element.grid.cells.map((reel) => reel.length)).toEqual([2, 2, 2]);
  expect(element.grid.cells[2]?.[1]).toEqual({
    x: 60,
    y: -145,
    width: 100,
    height: 75,
  });
  expect(system.element(cells).reel(2).rest).toEqual({
    x: 50,
    y: -75,
    width: 100,
    height: 150,
  });
});

it("keeps what is attached to an element or a reel", () => {
  const { system, standIn } = setUp();
  const element = system.element(button);
  const text = element.attachText({ size: 20, color: "#ffffff" });
  const drawing = element.attachDrawing();
  text.write("Spin");
  drawing.draw([
    { shape: "ellipse", x: 0, y: 0, width: 9, height: 9, fill: "#ff0000" },
  ]);
  expect(standIn.attached(system.element(button))).toEqual([
    { look: { size: 20, color: "#ffffff" }, text: "Spin" },
    {
      shapes: [
        { shape: "ellipse", x: 0, y: 0, width: 9, height: 9, fill: "#ff0000" },
      ],
    },
  ]);
  text.remove();
  expect(standIn.attached(element)).toHaveLength(1);
  system.element(cells).reel(0).attachDrawing();
  expect(standIn.attached(system.element(cells).reel(0))).toHaveLength(1);
  expect(standIn.attached(system.element(cells))).toEqual([]);
});

it("refuses to write to a node that was removed", () => {
  const { system, standIn } = setUp();
  const element = system.element(button);
  const text = element.attachText({ size: 20, color: "#ffffff" });
  const drawing = element.attachDrawing();
  const symbol = element.attachSymbol({ x: 0, y: 0 });
  text.remove();
  drawing.remove();
  symbol.remove();
  expect(() => text.write("Spin")).toThrow("The text was removed.");
  expect(() => drawing.draw([])).toThrow("The drawing was removed.");
  expect(() => symbol.show(undefined)).toThrow("The symbol was removed.");
  expect(standIn.attached(element)).toEqual([]);
  text.remove();
  drawing.remove();
  symbol.remove();
});

it("attaches symbols from the scene's listed ids and refuses unlisted ones", () => {
  const clock = createStandInClock();
  const standIn = createStandInStage(clock.system, {
    table: {
      elements: { cells: { x: 0, y: 0, width: 200, height: 100 } },
      reels: {
        element: "cells",
        opening: { x: 0, y: 0, width: 200, height: 100 },
        columns: 2,
        rows: 1,
        symbols: ["cherry", "wild.2x"],
        rest: [["cherry"], ["wild.2x"]],
      },
    },
  });
  const area = standIn.system.element(cells);
  expect([...area.grid.symbols]).toEqual(["cherry", "wild.2x"]);
  expect(area.grid.rest).toEqual([["cherry"], ["wild.2x"]]);
  const node = area.reel(0).attachSymbol({ x: -50, y: 0 });
  node.show("wild.2x");
  expect(standIn.attached(area.reel(0))).toEqual([
    { center: { x: -50, y: 0 }, symbol: "wild.2x" },
  ]);
  node.show(undefined);
  expect(standIn.attached(area.reel(0))).toEqual([
    { center: { x: -50, y: 0 }, symbol: undefined },
  ]);
  expect(() => node.show("lemon")).toThrow("lemon");
  node.remove();
  expect(standIn.attached(area.reel(0))).toEqual([]);
});

it("tells a follower of its scenes at once, now and at each change, until it leaves", () => {
  const clock = createStandInClock();
  const { running, followScenes } = createStandInStage(
    clock.system,
    { table: { elements: {} }, end: { elements: {} } },
    ["table"],
  );
  const seen: string[] = [];
  const leave = followScenes((onStage) => seen.push(onStage.join()));
  expect(seen).toEqual(["table"]);
  void running.call("bringOn", { scene: "end" });
  void running.call("reorder", { scene: "end", position: 1 });
  void running.call("takeOff", { scene: "table" });
  expect(seen).toEqual(["table", "end,table", "table,end", "end"]);
  leave();
  void running.call("takeOff", { scene: "end" });
  expect(seen).toHaveLength(4);
});

it("gives every element and reel the scene rectangle and updates it on turn", () => {
  const { system, standIn } = setUp();
  const area = system.element(cells);
  const reel0 = area.reel(0);
  const before = area.scene;
  expect(reel0.scene).toEqual(before);
  standIn.turn(true);
  expect(area.scene).not.toEqual(before);
  expect(reel0.scene).toEqual(area.scene);
});

it("moves an element's middle to another element or a reel cell softly and with an optional bow", async () => {
  const { clock, running, system, pose, heard } = setUp();
  const note = { scene: "table", element: "note" };
  // button center is (140, 220), note is { x: 0, y: 0, width: 10, height: 10 } -> center (5, 5).
  const travel = running.call("moveTo", {
    element: button,
    target: { element: "note" },
    ms: 96,
  });
  expect(pose()).toMatchObject({ x: 0, y: 0 });
  clock.advance(24);
  // Soft start: at a quarter of the time, it has covered less than a quarter of the distance.
  expect(pose().x).toBeLessThan(0);
  expect(pose().x).toBeGreaterThan(-135 * 0.25);
  expect(pose().y).toBeLessThan(0);
  expect(pose().y).toBeGreaterThan(-215 * 0.25);
  clock.advance(24);
  // At 48 ms: share = 0.5, smoothstep(0.5) = 0.5.
  expect(pose().x).toBeCloseTo(-67.5);
  expect(pose().y).toBeCloseTo(-107.5);
  clock.advance(48);
  await travel;
  expect(pose()).toMatchObject({ x: -135, y: -215 });
  expect(heard).toContainEqual(["moved", { element: button }]);

  // Move at once (no ms) to reel cell (2, 1): cell center in scene is (250, 112.5).
  // Relative to button rest center (140, 220): dx = 110, dy = -107.5.
  await running.call("moveTo", {
    element: button,
    target: { column: 2, row: 1 },
  });
  expect(pose()).toMatchObject({ x: 110, y: -107.5 });

  // Travel back to note with a bow (arc: 0.25): distance from (250, 112.5) to (5, 5) = hypot(-245, -107.5).
  const dist = Math.hypot(-245, -107.5);
  const bowed = running.call("moveTo", {
    element: button,
    target: { element: "note" },
    ms: 96,
    arc: 0.25,
  });
  clock.advance(48);
  // At midpoint (e = 0.5), y rises by 0.25 * dist * 4 * 0.5 * 0.5 = 0.25 * dist.
  const midSceneX = (250 + 5) / 2;
  const midSceneY = (112.5 + 5) / 2 - 0.25 * dist;
  expect(pose().x).toBeCloseTo(midSceneX - 140);
  expect(pose().y).toBeCloseTo(midSceneY - 220);
  clock.advance(48);
  await bowed;
  expect(pose().x).toBeCloseTo(-135);
  expect(pose().y).toBeCloseTo(-215);
  expect(system.element(note).pose).toMatchObject({ x: 0, y: 0 });
});

it("refuses invalid moveTo targets by name", async () => {
  const { running } = setUp();
  await expect(
    running.call("moveTo", {
      element: button,
      target: { element: "missing" },
    }),
  ).rejects.toThrow("missing");
  await expect(
    running.call("moveTo", {
      element: button,
      target: { element: "button" },
    }),
  ).rejects.toThrow("button");
  await expect(
    running.call("moveTo", {
      element: button,
      target: { column: 9, row: 0 },
    }),
  ).rejects.toThrow("9");
});

it("keeps the moveTo target across turns in flight, after arrival, and on double turn", async () => {
  const { clock, running, system, standIn, pose } = setUp();
  // In portrait, button is at { x: 200, y: 100, width: 40, height: 80 } -> center (220, 140),
  // note is at { x: 0, y: 0, width: 20, height: 20 } -> center (10, 10).
  const travel = running.call("moveTo", {
    element: button,
    target: { element: "note" },
    ms: 96,
  });
  clock.advance(48);
  // Halfway in landscape: (-67.5, -107.5)
  expect(pose().x).toBeCloseTo(-67.5);
  expect(pose().y).toBeCloseTo(-107.5);

  // Turn to portrait mid-flight: halfway from (220, 140) to (10, 10) is (-105, -65).
  standIn.turn(true);
  expect(pose().x).toBeCloseTo(-105);
  expect(pose().y).toBeCloseTo(-65);

  clock.advance(48);
  await travel;
  expect(pose().x).toBeCloseTo(-210);
  expect(pose().y).toBeCloseTo(-130);

  // After arrival, turning back to landscape moves button to landscape note center (-135, -215).
  standIn.turn(false);
  expect(pose().x).toBeCloseTo(-135);
  expect(pose().y).toBeCloseTo(-215);

  // Turning twice in one frame returns to landscape target.
  standIn.turn(true);
  standIn.turn(false);
  expect(pose().x).toBeCloseTo(-135);
  expect(pose().y).toBeCloseTo(-215);

  // Moving to 0, 0 brings it back to rest and clears the kept target.
  await running.call("move", { element: button, x: 0, y: 0 });
  expect(pose()).toMatchObject({ x: 0, y: 0 });
  standIn.turn(true);
  expect(pose()).toMatchObject({ x: 0, y: 0 });
  expect(system.element(button).pose).toMatchObject({ x: 0, y: 0 });
});

it("chains move and moveTo without jumping, works while hidden, and arrives at once with reduced motion", async () => {
  const { clock, running, system, standIn, pose } = setUp();
  const note = { scene: "table", element: "note" };

  // Active move interrupted mid-flight by moveTo starts where move is and carries move's velocity.
  const activeMove = running.call("move", {
    element: button,
    x: 80,
    y: -40,
    ms: 96,
  });
  clock.advance(48);
  expect(pose()).toMatchObject({ x: 40, y: -20 });
  const first = running.call("moveTo", {
    element: button,
    target: { element: "note" },
    ms: 96,
  });
  await activeMove;
  expect(pose()).toMatchObject({ x: 40, y: -20 });
  clock.advance(48);
  // Halfway between (40, -20) and (-135, -215), carrying active move velocity (80/96, -40/96) px/ms:
  // h10(0.5) = 0.125 => (+10, -5) from (-47.5, -117.5) => (-37.5, -122.5).
  expect(pose().x).toBeCloseTo(-37.5);
  expect(pose().y).toBeCloseTo(-122.5);

  // Interrupt mid-flight with a second moveTo to reel cell (2, 1): starts from (-37.5, -122.5), no jump!
  const second = running.call("moveTo", {
    element: button,
    target: { column: 2, row: 1 },
    ms: 96,
  });
  await first;
  expect(pose().x).toBeCloseTo(-37.5);
  expect(pose().y).toBeCloseTo(-122.5);
  clock.advance(48);
  // Halfway along second moveTo, carrying first's velocity at 48 ms:
  // v1 = ((-175 * 1.5 - 80 * 0.25) / 96, (-195 * 1.5 + 40 * 0.25) / 96) = (-282.5 / 96, -282.5 / 96).
  expect(pose().x).toBeCloseTo(36.25 - 282.5 * 0.125);
  expect(pose().y).toBeCloseTo(-115 - 282.5 * 0.125);
  clock.advance(48);
  await second;
  expect(pose().x).toBeCloseTo(110);
  expect(pose().y).toBeCloseTo(-107.5);

  // Hidden element still travels and arrives when shown.
  await running.call("hide", { element: button });
  expect(pose().visible).toBe(false);
  const hiddenMove = running.call("moveTo", {
    element: button,
    target: { element: "note" },
    ms: 96,
  });
  clock.advance(96);
  await hiddenMove;
  await running.call("show", { element: button });
  expect(pose()).toMatchObject({ x: -135, y: -215, visible: true });

  // Reduced motion puts the element at the target at once.
  standIn.setReducedMotion(true);
  await running.call("moveTo", {
    element: button,
    target: { column: 0, row: 0 },
    ms: 500,
    arc: 0.3,
  });
  expect(clock.waiting()).toBe(0);
  // Cell (0, 0) center in landscape is (50, 37.5); relative to button (140, 220) is (-90, -182.5).
  expect(pose().x).toBeCloseTo(-90);
  expect(pose().y).toBeCloseTo(-182.5);
  expect(system.element(note).pose).toMatchObject({ x: 0, y: 0 });
});

it("keeps a cell start target across a rotation while travelling to another element (A1)", async () => {
  const clock = createStandInClock();
  const standIn = createStandInStage(clock.system, {
    table: {
      size: { x: 0, y: 0, width: 1000, height: 600 },
      elements: {
        gem: { x: 400, y: 500, width: 40, height: 40 },
        cells: { x: 100, y: 100, width: 300, height: 150 },
        drum: { x: 800, y: 100, width: 80, height: 80 },
      },
      reels: {
        element: "cells",
        opening: { x: 100, y: 100, width: 300, height: 150 },
        columns: 3,
        rows: 2,
      },
      portrait: {
        size: { x: 0, y: 0, width: 600, height: 1000 },
        elements: {
          gem: { x: 500, y: 800, width: 40, height: 40 },
          cells: { x: 60, y: 400, width: 300, height: 150 },
          drum: { x: 200, y: 60, width: 80, height: 80 },
        },
      },
    },
  });
  const gemRef = { scene: "table", element: "gem" };
  const gem = standIn.system.element(gemRef);
  // Put gem at cell (0, 0) at once.
  await standIn.running.call("moveTo", {
    element: gemRef,
    target: { column: 0, row: 0 },
  });
  // Travel from cell (0, 0) to drum over 96 ms.
  const travel = standIn.running.call("moveTo", {
    element: gemRef,
    target: { element: "drum" },
    ms: 96,
  });
  // Halfway in landscape: cell (0,0) center (150, 137.5) -> drum center (840, 140) => mid (495, 138.75).
  clock.advance(48);
  expect(-gem.scene.x + gem.pose.x).toBeCloseTo(495);
  expect(-gem.scene.y + gem.pose.y).toBeCloseTo(138.75);

  // Turn to portrait: cell (0,0) center (110, 437.5) -> drum center (240, 100) => mid (175, 268.75).
  standIn.turn(true);
  expect(-gem.scene.x + gem.pose.x).toBeCloseTo(175);
  expect(-gem.scene.y + gem.pose.y).toBeCloseTo(268.75);

  clock.advance(48);
  await travel;
  expect(-gem.scene.x + gem.pose.x).toBeCloseTo(240);
  expect(-gem.scene.y + gem.pose.y).toBeCloseTo(100);
});

it("keeps speed when a moveTo replaces another and keeps the successor live across a rotation (A2)", async () => {
  const clock = createStandInClock();
  const standIn = createStandInStage(clock.system, {
    table: {
      size: { x: 0, y: 0, width: 1000, height: 600 },
      elements: {
        gem: { x: 0, y: 0, width: 20, height: 20 },
        a: { x: 300, y: 0, width: 20, height: 20 },
        b: { x: 300, y: 300, width: 20, height: 20 },
      },
      portrait: {
        size: { x: 0, y: 0, width: 600, height: 1000 },
        elements: {
          gem: { x: 0, y: 0, width: 20, height: 20 },
          a: { x: 300, y: 0, width: 20, height: 20 },
          b: { x: 100, y: 700, width: 20, height: 20 },
        },
      },
    },
  });
  const gemRef = { scene: "table", element: "gem" };
  const gem = standIn.system.element(gemRef);

  // Move from (10, 10) to a (310, 10) over 160 ms. At 80 ms (u = 0.5), speed is 1.5 * 300 / 160 = 2.8125 px/ms.
  const first = standIn.running.call("moveTo", {
    element: gemRef,
    target: { element: "a" },
    ms: 160,
  });
  clock.advance(80);
  expect(gem.pose.x).toBeCloseTo(150);
  expect(gem.pose.y).toBeCloseTo(0);

  // Replace with moveTo b (310, 310) over 160 ms.
  let firstResolved = 0;
  void first.then(() => {
    firstResolved += 1;
  });
  const second = standIn.running.call("moveTo", {
    element: gemRef,
    target: { element: "b" },
    ms: 160,
  });
  await first;
  expect(firstResolved).toBe(1);

  // One frame (16 ms, u = 0.1): x must carry initial speed v0 = 2.8125 px/ms:
  // 150 + 150 * smoothstep(0.1) + 2.8125 * 160 * 0.1 * 0.9^2 = 150 + 4.2 + 36.45 = 190.65.
  clock.advance(16);
  expect(gem.pose.x).toBeCloseTo(190.65, 2);

  // After awaiting first, first's finally must NOT have deleted second from activeMoveTo:
  // turning to portrait must immediately update gem toward portrait b (110, 710).
  standIn.turn(true);
  const u = 0.1;
  const e = u * u * (3 - 2 * u);
  const expectedPortraitY = 0 + 700 * e;
  expect(gem.pose.y).toBeCloseTo(expectedPortraitY, 2);

  clock.advance(144);
  await second;
  expect(gem.pose.x).toBeCloseTo(100);
  expect(gem.pose.y).toBeCloseTo(700);
});

it("resolves a moving target after other motions of the same frame and handles mutual moveTo without hanging (A3)", async () => {
  const clock = createStandInClock();
  const standIn = createStandInStage(clock.system, {
    table: {
      size: { x: 0, y: 0, width: 1000, height: 600 },
      elements: {
        a: { x: 0, y: 0, width: 20, height: 20 },
        b: { x: 100, y: 0, width: 20, height: 20 },
      },
    },
  });
  const aRef = { scene: "table", element: "a" };
  const bRef = { scene: "table", element: "b" };
  const a = standIn.system.element(aRef);
  const b = standIn.system.element(bRef);

  // Start moveTo(a -> b) BEFORE move(b, +96, 0).
  const toB = standIn.running.call("moveTo", {
    element: aRef,
    target: { element: "b" },
    ms: 96,
  });
  const moveB = standIn.running.call("move", {
    element: bRef,
    x: 96,
    y: 0,
    ms: 96,
  });

  // At 48 ms (u = 0.5): b has moved to +48 (scene x = 158). a (rest scene x = 10) must be halfway to 158 => pose.x = 74.
  clock.advance(48);
  expect(b.pose.x).toBeCloseTo(48);
  expect(a.pose.x).toBeCloseTo(74);

  // At 96 ms (u = 1): b is at +96 (scene x = 206). a must stand at b's final center => pose.x = 196.
  clock.advance(48);
  await Promise.all([toB, moveB]);
  expect(b.pose.x).toBeCloseTo(96);
  expect(a.pose.x).toBeCloseTo(196);

  // Module moving b in a clock.eachFrame registered AFTER moveTo(a -> b):
  await standIn.running.call("move", { element: aRef, x: 0, y: 0 });
  await standIn.running.call("move", { element: bRef, x: 0, y: 0 });
  const toModB = standIn.running.call("moveTo", {
    element: aRef,
    target: { element: "b" },
    ms: 96,
  });
  const stopMod = clock.system.eachFrame((now) => {
    b.move(now - 96, 0);
  });
  clock.advance(96);
  stopMod();
  await toModB;
  expect(b.pose.x).toBeCloseTo(96);
  expect(a.pose.x).toBeCloseTo(196);

  // Mutual moveTo (a -> b and b -> a) must not hang or recurse forever.
  await standIn.running.call("move", { element: aRef, x: 0, y: 0 });
  await standIn.running.call("move", { element: bRef, x: 0, y: 0 });
  const ab = standIn.running.call("moveTo", {
    element: aRef,
    target: { element: "b" },
    ms: 96,
  });
  const ba = standIn.running.call("moveTo", {
    element: bRef,
    target: { element: "a" },
    ms: 96,
  });
  clock.advance(96);
  await Promise.all([ab, ba]);
  expect(Number.isFinite(a.pose.x)).toBe(true);
  expect(Number.isFinite(b.pose.x)).toBe(true);
});

it("keeps plain move timing and immediate event order identical to main", async () => {
  const clock = createStandInClock();
  const standIn = createStandInStage(clock.system, {
    table: {
      size: { x: 0, y: 0, width: 1000, height: 600 },
      elements: {
        a: { x: 0, y: 0, width: 20, height: 20 },
        b: { x: 100, y: 0, width: 20, height: 20 },
      },
    },
  });
  const aRef = { scene: "table", element: "a" };
  const bRef = { scene: "table", element: "b" };
  const a = standIn.system.element(aRef);
  const b = standIn.system.element(bRef);

  // Two 160 ms moves started 8 ms apart: at 168 ms, the second one has finished at 80.
  const first = standIn.running.call("move", {
    element: aRef,
    x: 160,
    y: 0,
    ms: 160,
  });
  clock.advance(8);
  const second = standIn.running.call("move", {
    element: bRef,
    x: 80,
    y: 0,
    ms: 160,
  });
  clock.advance(160);
  expect(a.pose.x).toBe(160);
  expect(b.pose.x).toBe(80);
  await Promise.all([first, second]);

  // Immediate fade, move, hide announce in main's order: elementHidden, faded, moved.
  const events: string[] = [];
  const leave = standIn.running.listen((event) => events.push(event));
  await Promise.all([
    standIn.running.call("fade", { element: aRef, to: 0.5 }),
    standIn.running.call("move", { element: aRef, x: 10, y: 0 }),
    standIn.running.call("hide", { element: aRef }),
  ]);
  leave();
  expect(events).toEqual(["elementHidden", "faded", "moved"]);
});

it("keeps an arrived moveTo object where it arrived when its target keeps moving and another way targets it", async () => {
  const clock = createStandInClock();
  const standIn = createStandInStage(clock.system, {
    table: {
      size: { x: 0, y: 0, width: 1000, height: 600 },
      elements: {
        a: { x: 0, y: 0, width: 20, height: 20 },
        b: { x: 100, y: 0, width: 20, height: 20 },
        c: { x: 0, y: 100, width: 20, height: 20 },
      },
    },
  });
  const aRef = { scene: "table", element: "a" };
  const bRef = { scene: "table", element: "b" };
  const cRef = { scene: "table", element: "c" };
  const a = standIn.system.element(aRef);
  const b = standIn.system.element(bRef);
  const c = standIn.system.element(cRef);

  // A travels to B in 160 ms while B moves by +320 over 320 ms.
  const aToB = standIn.running.call("moveTo", {
    element: aRef,
    target: { element: "b" },
    ms: 160,
  });
  const moveB = standIn.running.call("move", {
    element: bRef,
    x: 320,
    y: 0,
    ms: 320,
  });

  clock.advance(160);
  await aToB;
  // At 160 ms, B is at +160 (scene x = 270), so A arrived at pose.x = 260.
  expect(b.pose.x).toBeCloseTo(160);
  expect(a.pose.x).toBeCloseTo(260);

  // Finish B's move (+320, scene x = 430). A must stay where it arrived (260).
  clock.advance(160);
  await moveB;
  expect(b.pose.x).toBeCloseTo(320);
  expect(a.pose.x).toBeCloseTo(260);

  // Now C travels toward A. A must NOT jump by 160 px to B's later position!
  const cToA = standIn.running.call("moveTo", {
    element: cRef,
    target: { element: "a" },
    ms: 160,
  });
  clock.advance(16);
  expect(a.pose.x).toBeCloseTo(260);
  clock.advance(144);
  await cToA;
  expect(a.pose.x).toBeCloseTo(260);
  expect(c.pose.x).toBeCloseTo(260);
  expect(c.pose.y).toBeCloseTo(-100);
});

it("settles a replaced moveTo silently without announcing moved while keeping move-over-move as on main", async () => {
  const clock = createStandInClock();
  const standIn = createStandInStage(clock.system, {
    table: {
      size: { x: 0, y: 0, width: 1000, height: 600 },
      elements: {
        gem: { x: 0, y: 0, width: 20, height: 20 },
        a: { x: 320, y: 0, width: 20, height: 20 },
        b: { x: 320, y: 200, width: 20, height: 20 },
      },
    },
  });
  const gemRef = { scene: "table", element: "gem" };
  const gem = standIn.system.element(gemRef);
  const arrivals: { at: number; x: number; y: number }[] = [];
  const leave = standIn.running.listen((event) => {
    if (event === "moved") {
      arrivals.push({ at: clock.system.now(), x: gem.pose.x, y: gem.pose.y });
    }
  });

  // Replace moveTo with another moveTo at 192 ms: first ends silently, only second announces moved.
  const first = standIn.running.call("moveTo", {
    element: gemRef,
    target: { element: "a" },
    ms: 400,
  });
  clock.advance(192);
  const second = standIn.running.call("moveTo", {
    element: gemRef,
    target: { element: "b" },
    ms: 400,
  });
  await first;
  expect(arrivals).toEqual([]);

  clock.advance(400);
  await second;
  expect(arrivals).toHaveLength(1);
  expect(arrivals[0]!.at).toBe(592);
  expect(arrivals[0]!.x).toBeCloseTo(320);
  expect(arrivals[0]!.y).toBeCloseTo(200);

  // Replace moveTo with move: replaced moveTo ends silently, move announces when done.
  arrivals.length = 0;
  const third = standIn.running.call("moveTo", {
    element: gemRef,
    target: { element: "a" },
    ms: 400,
  });
  clock.advance(96);
  const fourth = standIn.running.call("move", {
    element: gemRef,
    x: 0,
    y: 0,
    ms: 160,
  });
  await third;
  expect(arrivals).toEqual([]);
  clock.advance(160);
  await fourth;
  expect(arrivals).toHaveLength(1);
  expect(arrivals[0]!.x).toBeCloseTo(0);

  // Plain move replacing plain move still announces as on main (both calls announce moved).
  arrivals.length = 0;
  const m1 = standIn.running.call("move", {
    element: gemRef,
    x: 100,
    y: 0,
    ms: 160,
  });
  clock.advance(80);
  const m2 = standIn.running.call("move", {
    element: gemRef,
    x: 200,
    y: 0,
    ms: 160,
  });
  await m1;
  expect(arrivals).toHaveLength(1);
  clock.advance(160);
  await m2;
  expect(arrivals).toHaveLength(2);
  leave();
});

it("keeps speed when a move replaces an active moveTo while keeping move-over-move linear", async () => {
  const clock = createStandInClock();
  const standIn = createStandInStage(clock.system, {
    table: {
      size: { x: 0, y: 0, width: 1000, height: 600 },
      elements: {
        gem: { x: 0, y: 0, width: 20, height: 20 },
        a: { x: 320, y: 0, width: 20, height: 20 },
      },
    },
  });
  const gemRef = { scene: "table", element: "gem" };
  const gem = standIn.system.element(gemRef);

  const way = standIn.running.call("moveTo", {
    element: gemRef,
    target: { element: "a" },
    ms: 400,
  });
  clock.advance(192);
  const x0 = gem.pose.x;
  const v0 = (320 * 6 * 0.48 * 0.52) / 400; // 1.19808 px/ms

  // Replace moveTo with a 200 ms move of +20 px (linear speed would drop to 0.1 px/ms).
  const toX = x0 + 20;
  const takeOver = standIn.running.call("move", {
    element: gemRef,
    x: toX,
    y: 0,
    ms: 200,
  });
  await way;

  // After one 16 ms frame (u = 0.08): smoothstep(u) + v0 * ms * u * (1 - u)^2.
  clock.advance(16);
  const u = 16 / 200;
  const e = u * u * (3 - 2 * u);
  const h10 = u * (1 - u) * (1 - u);
  expect(gem.pose.x).toBeCloseTo(x0 + 20 * e + v0 * 200 * h10, 3);

  clock.advance(192);
  await takeOver;
  expect(gem.pose.x).toBeCloseTo(toX, 3);

  // A move replacing a plain move stays linear (as on main).
  const m1 = standIn.running.call("move", {
    element: gemRef,
    x: toX + 160,
    y: 0,
    ms: 160,
  });
  clock.advance(80);
  const midX = gem.pose.x;
  const m2 = standIn.running.call("move", {
    element: gemRef,
    x: midX + 20,
    y: 0,
    ms: 200,
  });
  await m1;
  clock.advance(16);
  expect(gem.pose.x).toBeCloseTo(midX + 20 * (16 / 200), 3);
  clock.advance(192);
  await m2;
});

it("keeps an element clip playing while moveTo moves the same element", async () => {
  const clock = createStandInClock();
  const standIn = createStandInStage(clock.system, {
    table: {
      size: { x: 0, y: 0, width: 1000, height: 600 },
      elements: {
        gem: { x: 0, y: 0, width: 20, height: 20 },
        drum: { x: 200, y: 0, width: 20, height: 20 },
      },
      clips: [
        {
          name: "glow",
          subject: { kind: "element", id: "gem" },
          length: 224,
          repeating: false,
        },
      ],
    },
  });
  const gemRef = { scene: "table", element: "gem" };
  const gem = standIn.system.element(gemRef);

  const clip = standIn.running.call("playClip", {
    element: gemRef,
    clip: "glow",
  });
  const travel = standIn.running.call("moveTo", {
    element: gemRef,
    target: { element: "drum" },
    ms: 160,
  });

  // Mid-flight at 80 ms: clip is still active and gem is halfway to drum.
  clock.advance(80);
  expect(standIn.running.read("playing")).toHaveLength(1);
  expect(gem.pose.x).toBeCloseTo(100);

  // At 160 ms: moveTo arrives at drum while the 224 ms clip continues playing.
  clock.advance(80);
  await travel;
  expect(gem.pose.x).toBeCloseTo(200);
  expect(standIn.running.read("playing")).toHaveLength(1);

  // At 224 ms: clip finishes normally and gem remains at drum.
  clock.advance(64);
  const clipResult = await clip;
  expect(clipResult["reason"]).toBe("finished");
  expect(gem.pose.x).toBeCloseTo(200);
});

it("starts a new moveTo from where an arrived object stands when its former target moved on, including across a rotation", async () => {
  const clock = createStandInClock();
  const standIn = createStandInStage(clock.system, {
    table: {
      size: { x: 0, y: 0, width: 1000, height: 600 },
      elements: {
        a: { x: 0, y: 0, width: 20, height: 20 },
        b: { x: 260, y: 0, width: 20, height: 20 },
        home: { x: 0, y: 0, width: 20, height: 20 },
      },
      portrait: {
        size: { x: 0, y: 0, width: 600, height: 1000 },
        elements: {
          a: { x: 40, y: 200, width: 20, height: 20 },
          b: { x: 400, y: 600, width: 20, height: 20 },
          home: { x: 100, y: 500, width: 20, height: 20 },
        },
      },
    },
  });
  const aRef = { scene: "table", element: "a" };
  const bRef = { scene: "table", element: "b" };
  const a = standIn.system.element(aRef);
  const b = standIn.system.element(bRef);

  // A arrives at B (x = 260), then B moves on to x = 420.
  await standIn.running.call("moveTo", {
    element: aRef,
    target: { element: "b" },
  });
  expect(a.pose.x).toBeCloseTo(260);
  await standIn.running.call("move", { element: bRef, x: 160, y: 0 });
  expect(-b.scene.x + b.pose.x).toBeCloseTo(430);
  expect(a.pose.x).toBeCloseTo(260);

  // A sets off toward home (x = 0) in 160 ms: first picture (16 ms, u = 0.1, e = 0.028)
  // must be 260 - 260 * 0.028 = 252.72, not 420 - 420 * 0.028 = 408.24.
  const travel = standIn.running.call("moveTo", {
    element: aRef,
    target: { element: "home" },
    ms: 160,
  });
  clock.advance(16);
  expect(a.pose.x).toBeCloseTo(252.72, 2);

  // Rotate to portrait halfway through (80 ms, u = 0.5): because A no longer stood on B,
  // its start stays offset (260, 0) from A's portrait rest center (50, 210) => (310, 210),
  // halfway to portrait home center (110, 510) => (210, 360) (not portrait B at 410, 610).
  clock.advance(64);
  standIn.turn(true);
  expect(-a.scene.x + a.pose.x).toBeCloseTo(210, 2);
  expect(-a.scene.y + a.pose.y).toBeCloseTo(360, 2);

  clock.advance(80);
  await travel;
  expect(-a.scene.x + a.pose.x).toBeCloseTo(110, 2);
  expect(-a.scene.y + a.pose.y).toBeCloseTo(510, 2);
});
