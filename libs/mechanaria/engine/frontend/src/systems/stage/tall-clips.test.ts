import type { Clip, MotionDocument, Rig } from "@slotbench/motion";
import wholeGame from "@slotbench/scene/fixtures/whole-game.json" with { type: "json" };
import { Container, Mesh, MeshGeometry, RenderLayer, Texture } from "pixi.js";
import { describe, expect, it, vi } from "vitest";
import { extractClipFacts } from "../../motion/index.ts";
import { readScene } from "../../scene/index.ts";
import { buildScene } from "./build-scene.ts";
import { createStageMotion, type StageMotion } from "./motion.ts";

/** A rig of one square mesh on one bone, the size of the element's picture. */
function rigOf(element: string, variant: Rig["variant"]): Rig {
  const { width, height } = variant.crop.output;
  return {
    target: { kind: "element", id: element },
    variant,
    bones: [{ id: "root", name: "root", joint: { x: width / 2, y: height } }],
    parts: [
      {
        id: "body",
        pictureId: variant.id,
        region: { x: 0, y: 0, width, height },
        pictures: { open: { pictureId: `${element}-open` } },
        mesh: {
          vertices: [
            [0, 0, [["root", 1]]],
            [width, 0, [["root", 1]]],
            [width, height, [["root", 1]]],
            [0, height, [["root", 1]]],
          ],
          indices: [0, 1, 2, 0, 2, 3],
        },
      },
    ],
  };
}

/** How high it has risen after this share of its length, between two keys. */
const risen = (share: number) => 200 * share * share * (3 - 2 * share);

/** It rises by 200 scene pixels, shows another picture from 500 ms, and loops. */
const opens = (element: string, name = "opens"): Clip => ({
  kind: "movement",
  id: `${element}-${name}`,
  name,
  target: { kind: "element", id: element },
  length: 2_000,
  strength: 1,
  hold: 0,
  easing: "even",
  loop: { start: 1_000, end: 2_000 },
  bones: [
    {
      boneId: "root",
      keys: [
        { at: 0, pose: [0, 0, 0, 1, 1] },
        { at: 1, pose: [0, -200, 0, 1, 1] },
      ],
    },
  ],
  pictures: [
    {
      partId: "body",
      keys: [
        { at: 0, picture: null },
        { at: 0.25, picture: "open" },
      ],
    },
  ],
});

function table(clips: readonly Clip[] = [opens("host"), opens("spin")]) {
  const read = readScene(wholeGame);
  const variant = (id: string) =>
    read.document.variants.find((one) => one.id === id)!;
  const motion: MotionDocument = {
    schemaVersion: 1,
    rigs: [rigOf("host", variant("host-1")), rigOf("spin", variant("spin-1"))],
    clips: [...clips],
  };
  const facts = extractClipFacts(motion);
  const scene = {
    ...read,
    clips: facts,
    motion: { document: motion, checksum: "", clips: facts, pictures: [] },
  };
  const textures = new Map<string, Texture>();
  const layouts = [
    scene,
    scene.portrait!,
    ...[...scene.looks!.values()].flatMap(({ landscape, portrait }) => [
      landscape,
      portrait!,
    ]),
  ];
  const texture = (id: string) =>
    textures.set(id, textures.get(id) ?? new Texture({ label: id }));
  for (const layout of layouts) {
    for (const { imageId } of layout.elementSprites.values()) texture(imageId);
    for (const { symbol, shadow } of layout.symbols.values()) {
      for (const id of [symbol.id, ...(shadow ? [shadow.id] : [])]) texture(id);
    }
  }
  texture("host-open");
  texture("spin-open");
  const made: { motion?: StageMotion } = {};
  const built = buildScene(
    scene,
    textures,
    () => {},
    undefined,
    false,
    scene.id,
    () => undefined,
    {
      tallClips: (sceneId, elementId) => made.motion?.tall(sceneId, elementId),
    },
  );
  made.motion = createStageMotion(
    { [scene.id]: scene },
    new Map([[scene.id, { built }]]),
    textures,
    () => {},
    () => 0,
  );
  const area = built.elements.get("reels")!;
  const isMesh = (node: Container): node is Mesh => node instanceof Mesh;
  const meshes = (node: Container): Mesh[] => [
    ...(isMesh(node) ? [node] : []),
    ...node.children.flatMap((child) => (child.visible ? meshes(child) : [])),
  ];
  const element = (id: string) => built.elements.get(id)!;
  const attach = (column: number) => {
    const reel = area.reel(column);
    return { reel, node: reel.attachTall(element("host"), element("spin")) };
  };
  /** The meshes on a reel, those beneath first as the reel holds them. */
  const drawn = (column: number) => meshes(area.reel(column).container);
  const top = (mesh: Mesh) => {
    const { geometry } = mesh;
    if (!(geometry instanceof MeshGeometry)) throw new Error("No mesh.");
    return geometry.positions[1];
  };
  const change = (to: () => void) => {
    made.motion!.beforeViewChange(scene.id);
    to();
    made.motion!.afterViewChange(scene.id);
  };
  return { built, area, element, attach, drawn, meshes, isMesh, top, change };
}

const standing = { rise: 1, opacity: 1, beneath: 1, rolled: 0 };
const at = (time: number) => ({ ...standing, clip: { row: undefined, time } });

describe("the clips of an open reel", () => {
  it("tells what each picture plays, and when the reel counts as open", () => {
    const { attach } = table();
    const opensAtItsLoop = { name: "opens", opensAt: 1_000, loops: true };
    expect(attach(0).node.clips()).toEqual({
      picture: opensAtItsLoop,
      beneath: opensAtItsLoop,
    });
  });

  it("draws each reel at its own time, and no other reel", () => {
    const { attach, drawn, top } = table();
    const [first, second] = [attach(0), attach(1)];
    attach(2);
    first.node.show(at(100));
    second.node.show(at(700));
    for (const [column, share] of [
      [0, 0.05],
      [1, 0.35],
    ] as const) {
      for (const at of drawn(column).map(top)) {
        expect(at).toBeCloseTo(-risen(share), 4);
      }
    }
    expect(drawn(0).map((mesh) => mesh.texture.label)).toEqual([
      "spin-1",
      "host-1",
    ]);
    expect(drawn(1).map((mesh) => mesh.texture.label)).toEqual([
      "spin-open",
      "host-open",
    ]);
    expect(drawn(2)).toEqual([]);
    first.node.show(undefined);
    expect(drawn(0)).toEqual([]);
    expect(drawn(1)).toHaveLength(2);
  });

  it("draws each clip once for a picture, however often it is asked to", () => {
    const { attach, drawn } = table();
    const { reel, node } = attach(0);
    node.show(at(700));
    // A rig is drawn anew when its corners are sent to the graphics card again.
    const sent = drawn(0).map((mesh) => {
      if (!(mesh.geometry instanceof MeshGeometry)) throw new Error("No mesh.");
      return vi.spyOn(mesh.geometry.getBuffer("aPosition"), "update");
    });
    const draws = () => sent.map((spy) => spy.mock.calls.length);
    expect(sent).toHaveLength(2);
    // The same again, only its place and its opacity, and a win that lights it.
    node.show(at(700));
    node.show({ ...at(700), rolled: 1, opacity: 0.5 });
    const layer = new RenderLayer();
    reel.liftTall({ layer, brightness: 1 });
    reel.liftTall({ layer, brightness: 1 });
    reel.liftTall(undefined);
    expect(draws()).toEqual([0, 0]);
    node.show(at(716));
    expect(draws()).toEqual([1, 1]);
  });

  it("plays the clip for the row of the landing, where it has one", () => {
    // The second row's clip rises only half as far.
    const lower = opens("host", "opens-2");
    const { attach, drawn, top } = table([
      opens("host"),
      {
        ...lower,
        bones: [
          {
            boneId: "root",
            keys: [
              { at: 0, pose: [0, 0, 0, 1, 1] },
              { at: 1, pose: [0, -100, 0, 1, 1] },
            ],
          },
        ],
      },
    ]);
    const { node } = attach(0);
    expect(node.clips(1).picture?.name).toBe("opens-2");
    expect(node.clips(0).picture?.name).toBe("opens");
    for (const [row, share] of [
      [1, 0.5],
      [0, 1],
      [undefined, 1],
    ] as const) {
      node.show({ ...standing, clip: { row, time: 700 } });
      expect(drawn(0).map(top)).toHaveLength(1);
      expect(drawn(0).map(top)[0]).toBeCloseTo(-risen(0.35) * share, 4);
    }
  });

  it("goes round in its loop without a jump", () => {
    const { attach, drawn, top } = table();
    const { node } = attach(0);
    const tops = [1_999, 2_000, 2_001].map((time) => {
      node.show(at(time));
      return drawn(0).map(top)[0]!;
    });
    node.show(at(1_000));
    expect(tops[1]).toBe(drawn(0).map(top)[0]);
  });

  it("makes its meshes once, when the reel gets its picture", () => {
    const { attach, area, meshes, isMesh } = table();
    const { node } = attach(0);
    const all = () => {
      const found: Mesh[] = [];
      const walk = (part: Container) => {
        if (isMesh(part)) found.push(part);
        part.children.forEach(walk);
      };
      walk(area.reel(0).container);
      return found;
    };
    const made = all();
    expect(made).toHaveLength(2);
    expect(meshes(area.reel(0).container)).toEqual([]);
    node.show(at(0));
    node.show(at(1_500));
    node.show(undefined);
    node.show(at(10));
    expect(all()).toEqual(made);
  });

  it("frees its graphics buffers with its scene, also when it is removed after it", () => {
    const { built, attach, drawn } = table();
    const { node } = attach(0);
    node.show(at(700));
    const buffers = drawn(0).flatMap((mesh) => {
      if (!(mesh.geometry instanceof MeshGeometry)) throw new Error("No mesh.");
      return mesh.geometry.buffers;
    });
    const held = () => buffers.filter((buffer) => !buffer.destroyed).length;
    expect(held()).toBeGreaterThanOrEqual(4);
    expect(held()).toBe(buffers.length);
    built.dispose();
    expect(held()).toBe(0);
    expect(() => node.remove()).not.toThrow();
  });

  it("leaves both elements to itself, out of the scene's own player", () => {
    const { attach, element, meshes } = table();
    const own = (id: string) => meshes(element(id).container);
    expect(own("host")).not.toEqual([]);
    expect(own("spin")).not.toEqual([]);
    attach(0);
    expect(own("host")).toEqual([]);
    expect(own("spin")).toEqual([]);
  });

  it("leaves an element without such a clip to the player, and to its picture", () => {
    const { attach, element, meshes, drawn } = table([
      opens("host"),
      opens("spin", "sway"),
    ]);
    const { node } = attach(0);
    expect(node.clips().beneath).toBeUndefined();
    expect(meshes(element("spin").container)).not.toEqual([]);
    node.show(at(0));
    expect(drawn(0)).toHaveLength(1);
  });
});

describe("an open reel whose layout changes", () => {
  // With less movement an open reel is shown once, and never again with another state.
  it("is drawn again after a rotation and a change of look, though it shows the same", () => {
    const { built, attach, drawn, change } = table();
    const { node } = attach(0);
    const still = { ...standing, clip: { row: undefined } };
    node.show(still);
    const draws = drawn(0).map((mesh) => {
      if (!(mesh.geometry instanceof MeshGeometry)) throw new Error("No mesh.");
      return vi.spyOn(mesh.geometry.getBuffer("aPosition"), "update");
    });
    node.show(still);
    expect(draws.map((spy) => spy.mock.calls.length)).toEqual([0, 0]);
    const look = [...readScene(wholeGame).looks!.keys()][0]!;
    for (const to of [
      () => built.turn(true),
      () => built.turn(false),
      () => built.setLook(look),
      () => built.setLook(undefined),
    ]) {
      for (const spy of draws) spy.mockClear();
      change(to);
      built.layoutChanged();
      expect(drawn(0)).toHaveLength(2);
      for (const spy of draws) expect(spy).toHaveBeenCalled();
    }
  });

  it("keeps its clip on the reel, and the player stays away", () => {
    const { built, attach, element, meshes, drawn, top, change } = table();
    const { node } = attach(0);
    node.show(at(700));
    const before = drawn(0).map(top);
    for (const tall of [true, false]) {
      change(() => built.turn(tall));
      built.layoutChanged();
      expect(drawn(0).map(top)).toEqual(before);
      expect(meshes(element("host").container)).toEqual([]);
      expect(meshes(element("spin").container)).toEqual([]);
    }
  });
});
