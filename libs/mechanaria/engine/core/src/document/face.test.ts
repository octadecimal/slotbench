import { describe, expect, it } from "vitest";
import { linkSchema, orchestrationsSchema } from "../contract/index.ts";
import { circularRuns } from "./check-orchestration.ts";
import { faceOf, groupOf, offerOf } from "./index.ts";
import { sampleWorld } from "./samples.test-support.ts";

const world = sampleWorld("frontend");
const link = (library: string, rest: object = {}) =>
  linkSchema.parse({ library, version: "0.1.0", ...rest });
const wait = { block: "wait-for-time", ms: 1 };

describe("a group's face", () => {
  const reelSet = faceOf(link("mechanaria-reel-set-frontend"), world);
  const wins = faceOf(link("mechanaria-win-presentation-frontend"), world);

  it("shows only what the group exposes", () => {
    expect(Object.keys(reelSet?.triggers ?? {})).toEqual([
      "spin",
      "stop",
      "stopSoon",
      "playClip",
    ]);
    expect(Object.keys(reelSet?.settings ?? {})).toEqual([
      "speed",
      "speedUpMs",
      "stagger",
      "bounce",
      "knock",
      "pullDistance",
      "pullMs",
      "startStagger",
      "minSpinMs",
      "springMs",
      "blurSpeed",
      "tensionSymbol",
      "tensionCount",
      "tensionFirstMs",
      "tensionNextMs",
      "tensionDarken",
      "tallSymbol",
      "waveMs",
      "waveFlat",
      "waveEarly",
      "leaveFrom",
      "leaveBy",
      "leaveRow",
      "leaveSink",
      "trail",
      "rollTint",
      "edgeFade",
      "waterline",
    ]);
    expect(Object.keys(reelSet?.reads ?? {})).toEqual([
      "canStopSoon",
      "landsIn",
    ]);
    expect(reelSet?.children).toEqual({});
  });

  it("shows the finishing event of each trigger it exposes", () => {
    expect(reelSet?.triggers["spin"]?.finishes).toBe("spinning");
    expect(reelSet?.triggers["playClip"]?.finishes).toBe("clipsEnded");
    expect(Object.keys(reelSet?.events ?? {}).sort()).toEqual([
      "clipEnded",
      "clipMarker",
      "clipStarted",
      "clipsEnded",
      "hurried",
      "reelLanded",
      "reelStopped",
      "spinning",
      "stopped",
      "tensionEnded",
      "tensionStarted",
    ]);
  });

  it("shows a whole child with its triggers, reads and settings", () => {
    const counter = offerOf(
      "winPresentation.counter",
      {
        ...(wins ? { winPresentation: wins } : {}),
      },
      world.systems,
    );
    expect(Object.keys(counter?.triggers ?? {})).toEqual(["countTo", "reset"]);
    expect(Object.keys(counter?.reads ?? {})).toEqual([
      "isCounting",
      "shownAmount",
      "isLeaving",
    ]);
    expect(wins?.settings["counter.countUpTime"]).toMatchObject({
      default: 700,
    });
  });

  it("shows the references of its children, so that a game can fill them", () => {
    expect(reelSet?.references["reels.root"]).toMatchObject({
      kind: "element",
    });
  });
});

it("puts a link's orchestration in place of one, and keeps the rest", () => {
  const name = "mechanaria-reel-set-frontend";
  const original = groupOf(link(name), world);
  const replaced = groupOf(
    link(name, { orchestrations: { spin: { title: "Mine", do: [wait] } } }),
    world,
  );
  expect(replaced?.orchestrations["spin"]?.title).toBe("Mine");
  expect(replaced).toEqual({
    ...original,
    orchestrations: {
      ...original?.orchestrations,
      spin: replaced?.orchestrations["spin"],
    },
  });
});

it("finds a circle of runs through any block, and only those inside it", () => {
  const run = (orchestration: string) => ({ block: "run", orchestration });
  const round = {
    left: { from: "lifecycle" },
    is: "equal",
    right: { value: "idle" },
  };
  const orchestrations = orchestrationsSchema.parse({
    outside: { title: "Outside", do: [run("one")] },
    one: { title: "One", do: [{ block: "first-of", do: [wait, run("two")] }] },
    two: {
      title: "Two",
      do: [{ block: "if", condition: round, then: [wait], else: [run("one")] }],
    },
  });
  expect(circularRuns(orchestrations)).toEqual(["one", "two"]);
});
