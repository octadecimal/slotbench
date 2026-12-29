import { BuiltScene } from "@slotbench/scene";
import { Container, Mesh, MeshGeometry, Sprite, Texture } from "pixi.js";
import { describe, expect, it } from "vitest";
import { clipEnd } from "./clip-end.js";
import type { Clip } from "./clip.js";
import type { MotionDocument } from "./document.js";
import { markersBetween } from "./index.js";
import { momentAt } from "./moment.js";
import type { Movement } from "./movement.js";
import { playMotion } from "./pixi/player.js";
import type { Sequence } from "./sequence.js";

const variant = {
  id: "hero-1",
  assetId: "hero",
  sourceId: "hero-src",
  crop: {
    source: { width: 100, height: 100 },
    region: { x: 0, y: 0, width: 100, height: 100 },
    output: { width: 100, height: 100 },
  },
  pivot: { x: 50, y: 50 },
};

const scene = BuiltScene.parse({
  projectId: "test",
  sceneId: "demo",
  state: "built",
  schemaVersion: 1,
  revisionId: "1",
  hierarchy: {
    roots: ["hero", "reels", "bg"],
    elements: [
      {
        id: "hero",
        name: "hero",
        kind: "prop",
        assetId: "hero",
        variantId: "hero-1",
        children: ["hero-art"],
      },
      { id: "hero-art", name: "artwork", kind: "artwork" },
      { id: "reels", name: "cells", kind: "reels" },
      {
        id: "bg",
        name: "bg",
        kind: "background",
        assetId: "hero",
        variantId: "hero-1",
      },
    ],
  },
  layouts: {
    landscape: {
      size: { width: 400, height: 300 },
      safeArea: { x: 0, y: 0, width: 400, height: 300 },
      placements: {
        hero: {
          position: { x: 200, y: 150 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          visible: true,
          opacity: 1,
        },
        "hero-art": {
          position: { x: 0, y: 0 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          visible: true,
          opacity: 1,
        },
        reels: {
          position: { x: 0, y: 0 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          visible: true,
          opacity: 1,
        },
        bg: {
          position: { x: 0, y: 0 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          visible: true,
          opacity: 1,
        },
      },
    },
  },
  grid: {
    opening: { x: 0, y: 0, width: 100, height: 100 },
    columns: 1,
    rows: 1,
    symbols: ["a"],
  },
  variants: [variant],
});

const moveA: Clip = {
  kind: "movement",
  id: "move-a",
  name: "a",
  target: { kind: "element", id: "hero" },
  length: 1000,
  hold: 0,
  strength: 1,
  easing: "even",
  whole: [
    { at: 0, pose: [100, 0, 0, 1, 1] },
    { at: 1, pose: [100, 0, 0, 1, 1] },
  ],
  bones: [],
};

const moveB: Clip = {
  kind: "movement",
  id: "move-b",
  name: "b",
  target: { kind: "element", id: "hero" },
  length: 1000,
  hold: 0,
  strength: 0.8,
  easing: "even",
  whole: [
    { at: 0, pose: [0, -100, 0, 1, 1] },
    { at: 1, pose: [0, -100, 0, 1, 1] },
  ],
  bones: [],
};

const particlesClip: Clip = {
  kind: "effect",
  id: "spark",
  name: "spark",
  place: { kind: "element", id: "hero" },
  length: 500,
  recipe: {
    kind: "particles",
    emission: { kind: "burst", count: 4 },
    life: [500, 500],
    speed: [10, 10],
    angle: [0, 0],
    drag: 0,
    gravity: 0,
    spin: [0, 0],
    spread: [0, 0],
    size: [[0, 10]],
    opacity: [[0, 0.8]],
    color: [[0, 0xffffff]],
    sprite: { kind: "picture", pictureId: "hero-1" },
  },
};

const sheenClip: Clip = {
  kind: "effect",
  id: "sheen",
  name: "sheen",
  place: { kind: "element", id: "hero" },
  length: 500,
  recipe: {
    kind: "sheen",
    color: 0xffffff,
    opacity: 0.8,
    width: 0.2,
    angle: 0,
    period: 500,
  },
};

const glowClip: Clip = {
  kind: "effect",
  id: "glow",
  name: "glow",
  place: { kind: "element", id: "hero" },
  length: 500,
  recipe: {
    kind: "glow",
    color: 0xffd779,
    opacity: 0.6,
    radius: 8,
  },
};

const framesClip: Clip = {
  kind: "frames",
  id: "burst-frames",
  name: "burst-frames",
  place: { kind: "element", id: "hero" },
  sheet: "hero-1",
  columns: 2,
  count: 4,
  fps: 10,
  length: 400,
  repeat: false,
};

const seqClip: Clip = {
  kind: "sequence",
  id: "combo",
  name: "combo",
  length: 1000,
  markers: [{ name: "hit", at: 200 }],
  blocks: [
    { id: "m", clipId: "move-b", start: 0, length: 1000 },
    { id: "p", clipId: "spark", start: 0, length: 500 },
    { id: "s", clipId: "sheen", start: 0, length: 500 },
    { id: "g", clipId: "glow", start: 0, length: 500 },
    { id: "f", clipId: "burst-frames", start: 0, length: 400 },
  ],
};

const moveAndSpark: Clip = {
  kind: "sequence",
  id: "move-spark",
  name: "move-spark",
  length: 1000,
  markers: [],
  blocks: [
    { id: "m", clipId: "move-b", start: 0, length: 1000 },
    { id: "p", clipId: "spark", start: 0, length: 500 },
  ],
};
const motion: MotionDocument = {
  schemaVersion: 1,
  rigs: [
    {
      target: { kind: "element", id: "hero" },
      variant,
      bones: [{ id: "root", name: "root", joint: { x: 50, y: 50 } }],
      parts: [
        {
          id: "body",
          pictureId: "hero-1",
          region: { x: 0, y: 0, width: 100, height: 100 },
          mesh: {
            vertices: [
              [0, 0, [["root", 1]]],
              [100, 0, [["root", 1]]],
              [100, 100, [["root", 1]]],
              [0, 100, [["root", 1]]],
            ],
            indices: [0, 1, 2, 0, 2, 3],
          },
        },
      ],
    },
  ],
  clips: [
    moveA,
    moveB,
    particlesClip,
    sheenClip,
    glowClip,
    framesClip,
    seqClip,
    moveAndSpark,
  ],
};

function openPlayer() {
  const rigParent = new Container();
  const rest = new Container();
  const front = new Container();
  const artwork = new Container();
  const texture = new Texture({ label: "hero-1" });
  const player = playMotion(
    {
      layout: scene,
      pictures: new Map([["hero-1", texture]]),
      front: () => front,
      artwork: () => artwork,
      rig: () => ({
        parent: rigParent,
        rest,
        layers: [
          {
            kind: "artwork",
            transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
            tint: "#ffffff",
            opacity: 1,
          },
        ],
      }),
    },
    motion,
  );
  const firstVertex = () => {
    const search = (node: Container): Mesh | undefined => {
      if (node instanceof Mesh) return node;
      for (const child of node.children) {
        const found = search(child);
        if (found) return found;
      }
      return undefined;
    };
    const mesh = search(rigParent);
    if (!mesh || !(mesh.geometry instanceof MeshGeometry)) return undefined;
    return [mesh.geometry.positions[0]!, mesh.geometry.positions[1]!] as const;
  };
  return { player, front, artwork, firstVertex };
}

describe("play options: blend", () => {
  it("blends over 120 ms by default, shows at once with blend 0, and honors custom blend durations", () => {
    const earlier = [{ clip: moveA, start: -500, end: 500 }];

    const def = momentAt(motion, moveB, 60, { earlier });
    expect(def?.whole.tx).toBeCloseTo(50);
    expect(def?.whole.ty).toBeCloseTo(-40);

    const instant = momentAt(motion, moveB, 0, { earlier, blend: 0 });
    expect(instant?.whole.tx).toBeCloseTo(0);
    expect(instant?.whole.ty).toBeCloseTo(-80);

    const slow = momentAt(motion, moveB, 150, { earlier, blend: 300 });
    expect(slow?.whole.tx).toBeCloseTo(50);
    expect(slow?.whole.ty).toBeCloseTo(-40);
  });

  it("keeps an ended earlier clip alive for custom blend > 120 in playMotion even after forget", () => {
    const { player, firstVertex } = openPlayer();
    const idA = player.play("a", 0, {
      target: { kind: "element", id: "hero" },
    });
    expect(idA).toBeDefined();
    player.stop(idA!, 500);
    player.play("b", 500, {
      target: { kind: "element", id: "hero" },
      blend: 400,
    });
    // Past 500 + 120, still halfway through the 400 ms blend at t = 700.
    player.forget(650);
    player.draw(700);
    const [x, y] = firstVertex()!;
    expect(x).toBeCloseTo(50);
    expect(y).toBeCloseTo(-40);

    // At t = 900, blend has completed.
    player.draw(900);
    const [xEnd, yEnd] = firstVertex()!;
    expect(xEnd).toBeCloseTo(0);
    expect(yEnd).toBeCloseTo(-80);
    player.destroy();
  });

  it("shows at once with blend 0 in playMotion", () => {
    const { player, firstVertex } = openPlayer();
    player.play("a", 0, { target: { kind: "element", id: "hero" } });
    player.play("b", 200, {
      target: { kind: "element", id: "hero" },
      blend: 0,
    });
    player.draw(200);
    const [x, y] = firstVertex()!;
    expect(x).toBeCloseTo(0);
    expect(y).toBeCloseTo(-80);
    player.destroy();
  });

  it("rejects invalid blend values", () => {
    const { player } = openPlayer();
    for (const bad of [-1, Number.NaN, Infinity]) {
      expect(() => momentAt(motion, moveB, 0, { blend: bad })).toThrow(
        RangeError,
      );
      expect(() =>
        player.play("b", 0, {
          target: { kind: "element", id: "hero" },
          blend: bad,
        }),
      ).toThrow(RangeError);
    }
    player.destroy();
  });

  it("keeps retained ended plays bounded across a long mixed-blend run and expires by each play's own blend", () => {
    const { player, front } = openPlayer();
    // Fixed-seed 10-minute run: 1,200 triggers at 500 ms intervals with 600,000 ms blends.
    let state = 728351;
    const nextInt = (bound: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state % bound;
    };
    const activeIds: number[] = [];
    for (let step = 0; step < 1200; step += 1) {
      const now = step * 500;
      const blend = nextInt(3) === 0 ? 600_000 : 250;
      const id = player.play("move-spark", now, { blend });
      if (id !== undefined) activeIds.push(id);
      player.draw(now + 100);
      player.forget(now + 100);
      // Every finished 250 ms blend drops its predecessors via per-subject T0, keeping retained plays bounded (max measured is 14).
      expect(front.children.length).toBeLessThanOrEqual(15);
      // Periodically simulate a snap (immediate stop without time).
      if (step > 0 && step % 240 === 0) {
        for (const active of activeIds.splice(0)) player.stop(active);
        player.draw(now + 100);
        player.forget(now + 100);
        expect(front.children.length).toBe(0);
      }
    }
    // Snap everything at the end: zero plays retained.
    for (const active of activeIds.splice(0)) player.stop(active);
    player.draw(600_500);
    player.forget(600_500);
    expect(front.children.length).toBe(0);

    // An unrelated play's 600,000 ms blend must not keep another ended play alive past its own blend.
    const shortId = player.play("move-spark", 700_000, { blend: 120 });
    expect(shortId).toBeDefined();
    player.draw(700_100);
    // Ended at 701,000; an unrelated play starts at 702,000 (after shortId ended) with 600,000 ms blend.
    const longId = player.play("b", 702_000, {
      target: { kind: "element", id: "hero" },
      blend: 600_000,
    });
    expect(longId).toBeDefined();
    player.draw(702_100);
    player.forget(702_100);
    // shortId ended at 701,000 (< 702,000) and its 120 ms tail ended at 701,120 -> forgotten!
    expect(front.children.length).toBe(0);
    player.destroy();
  });
});

describe("play options: strength", () => {
  it("multiplies movement strength, with 0 returning the rest pose", () => {
    // moveB has own strength 0.8 and pose y = -100, so full = -80, half = -40, zero = 0.
    const full = momentAt(motion, moveB, 500);
    const half = momentAt(motion, moveB, 500, { strength: 0.5 });
    const zero = momentAt(motion, moveB, 500, { strength: 0 });
    expect(full?.whole.ty).toBeCloseTo(-80);
    expect(half?.whole.ty).toBeCloseTo(-40);
    expect(zero?.whole.ty).toBeCloseTo(0);
  });

  it("fades particles, sheen, and glow and draws nothing for effects and frames at strength 0", () => {
    const pHalf = momentAt(motion, particlesClip, 100, { strength: 0.5 });
    expect(
      pHalf?.kind === "effect" &&
        pHalf.recipe.kind === "particles" &&
        pHalf.recipe.particles.every((p) => Math.abs(p.opacity - 0.4) < 1e-6),
    ).toBe(true);
    expect(
      momentAt(motion, particlesClip, 100, { strength: 0 }),
    ).toBeUndefined();

    const sHalf = momentAt(motion, sheenClip, 100, { strength: 0.5 });
    expect(
      sHalf?.kind === "effect" &&
        sHalf.recipe.kind === "sheen" &&
        sHalf.recipe.opacity,
    ).toBeCloseTo(0.4);
    expect(momentAt(motion, sheenClip, 100, { strength: 0 })).toBeUndefined();

    const gHalf = momentAt(motion, glowClip, 100, { strength: 0.5 });
    expect(
      gHalf?.kind === "effect" &&
        gHalf.recipe.kind === "glow" &&
        gHalf.recipe.opacity,
    ).toBeCloseTo(0.3);
    expect(momentAt(motion, glowClip, 100, { strength: 0 })).toBeUndefined();

    const fHalf = momentAt(motion, framesClip, 100, { strength: 0.5 });
    expect(fHalf?.kind).toBe("frames");
    expect(momentAt(motion, framesClip, 100, { strength: 0 })).toBeUndefined();
  });

  it("applies strength to every block of a sequence while keeping marker and end times", () => {
    expect(clipEnd(seqClip)).toBe(1000);
    expect(markersBetween(seqClip, 0, 500)).toEqual([{ name: "hit", at: 200 }]);

    const zero = momentAt(motion, seqClip, 100, { strength: 0 });
    expect(zero.kind).toBe("sequence");
    if (zero.kind === "sequence") {
      // Only the movement block remains (at rest pose); effects and frames draw nothing.
      expect(zero.blocks.map((b) => b.id)).toEqual(["m"]);
      expect(
        zero.blocks[0]?.moment.kind === "movement" &&
          zero.blocks[0].moment.whole.ty,
      ).toBeCloseTo(0);
    }

    const half = momentAt(motion, seqClip, 100, { strength: 0.5 });
    expect(half.kind).toBe("sequence");
    if (half.kind === "sequence") {
      expect(half.blocks.map((b) => b.id)).toEqual(["m", "p", "s", "g", "f"]);
      const moveBlock = half.blocks.find((b) => b.id === "m")!.moment;
      expect(moveBlock.kind === "movement" && moveBlock.whole.ty).toBeCloseTo(
        -40,
      );
      const glowBlock = half.blocks.find((b) => b.id === "g")!.moment;
      expect(
        glowBlock.kind === "effect" &&
          glowBlock.recipe.kind === "glow" &&
          glowBlock.recipe.opacity,
      ).toBeCloseTo(0.3);
    }
  });

  it("fades particles and hides effects and frames at strength 0 in playMotion", () => {
    const { player, front, firstVertex } = openPlayer();
    player.play("combo", 0, { strength: 0 });
    player.draw(100);
    expect(firstVertex()![1]).toBeCloseTo(0);
    expect(front.children).toHaveLength(0);
    player.destroy();

    const half = openPlayer();
    half.player.play("spark", 0, { strength: 0.5 });
    half.player.draw(100);
    const particleGroup = half.front.children[0]!;
    const sprites = particleGroup.children.filter(
      (child): child is Sprite => child instanceof Sprite && child.visible,
    );
    expect(sprites.length).toBe(4);
    expect(sprites[0]!.alpha).toBeCloseTo(0.4);
    half.player.destroy();
  });

  it("rejects invalid strength values", () => {
    const { player } = openPlayer();
    for (const bad of [-0.1, 1.1, Number.NaN, Infinity]) {
      expect(() => momentAt(motion, moveB, 0, { strength: bad })).toThrow(
        RangeError,
      );
      expect(() =>
        player.play("b", 0, {
          target: { kind: "element", id: "hero" },
          strength: bad,
        }),
      ).toThrow(RangeError);
    }
    player.destroy();
  });
});

describe("player lifecycle: clear, finite expiry, and selective update", () => {
  it("drops retained stopped poses on clear() so a new play starts without blending from before the cut", () => {
    const { player, front, firstVertex } = openPlayer();
    const idA = player.play("a", 0, {
      target: { kind: "element", id: "hero" },
      blend: 0,
    });
    expect(idA).toBeDefined();
    player.play("spark", 0);
    player.draw(200);
    expect(firstVertex()![0]).toBeCloseTo(100);
    expect(front.children.length).toBe(1);

    // Timed stop leaves moveA in retained blend history.
    player.stop(idA!, 200);
    player.clear();
    expect(front.children.length).toBe(0);

    // Starting moveB right at t = 200 with default blend must not blend from moveA (x = 100).
    player.play("b", 200, { target: { kind: "element", id: "hero" } });
    player.draw(200);
    const [x, y] = firstVertex()!;
    expect(x).toBeCloseTo(0);
    expect(y).toBeCloseTo(-80);
    player.destroy();
  });

  it("releases a finite clip immediately on forget(end) when no other play is active on its subject", () => {
    const { player, front } = openPlayer();
    const id = player.play("move-spark", 0);
    expect(id).toBeDefined();
    player.draw(100);
    expect(front.children.length).toBe(1);

    // At t = 1000, move-spark has ended and nothing else is playing on hero.
    player.draw(1000);
    player.forget(1000);
    expect(front.children.length).toBe(0);
    player.destroy();
  });

  it("keeps unchanged element meshes when update() is called with the same document after shownPictures changes", () => {
    const variantB = { ...variant, id: "hero-2", assetId: "hero" };
    const sidekickVariant = {
      ...variant,
      id: "sidekick-1",
      assetId: "sidekick",
    };
    const twoElementScene = BuiltScene.parse({
      ...scene,
      hierarchy: {
        roots: ["hero", "sidekick", "reels", "bg"],
        elements: [
          ...scene.hierarchy.elements,
          {
            id: "sidekick",
            name: "sidekick",
            kind: "prop",
            assetId: "sidekick",
            variantId: "sidekick-1",
            children: ["sidekick-art"],
          },
          { id: "sidekick-art", name: "artwork", kind: "artwork" },
        ],
      },
      layouts: {
        landscape: {
          ...scene.layouts.landscape,
          placements: {
            ...scene.layouts.landscape.placements,
            sidekick: {
              position: { x: 100, y: 150 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            "sidekick-art": {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
          },
        },
      },
      variants: [variant, variantB, sidekickVariant],
    });
    const twoElementMotion: MotionDocument = {
      schemaVersion: 1,
      rigs: [
        motion.rigs[0]!,
        {
          ...motion.rigs[0]!,
          variant: variantB,
          parts: [{ ...motion.rigs[0]!.parts[0]!, pictureId: "hero-2" }],
        },
        {
          ...motion.rigs[0]!,
          target: { kind: "element", id: "sidekick" },
          variant: sidekickVariant,
          parts: [{ ...motion.rigs[0]!.parts[0]!, pictureId: "sidekick-1" }],
        },
      ],
      clips: [
        moveA,
        {
          ...moveB,
          id: "sidekick-b",
          name: "b",
          target: { kind: "element", id: "sidekick" },
        },
      ],
    };
    const parents = new Map<string, Container>([
      ["hero", new Container()],
      ["sidekick", new Container()],
    ]);
    const rests = new Map<string, Container>([
      ["hero", new Container()],
      ["sidekick", new Container()],
    ]);
    const shownPictures = new Map<string, string>([
      ["element:hero", "hero-1"],
      ["element:sidekick", "sidekick-1"],
    ]);
    const tex = new Texture({ label: "shared" });
    const motionScene = {
      layout: twoElementScene,
      pictures: new Map([
        ["hero-1", tex],
        ["hero-2", tex],
        ["sidekick-1", tex],
      ]),
      shownPictures,
      front: () => new Container(),
      artwork: () => new Container(),
      rig: (rig: MotionDocument["rigs"][number]) => {
        if (rig.target.kind !== "element") return undefined;
        return {
          parent: parents.get(rig.target.id)!,
          rest: rests.get(rig.target.id)!,
          layers: [
            {
              kind: "artwork" as const,
              transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
              tint: "#ffffff",
              opacity: 1,
            },
          ],
        };
      },
    };
    const findMesh = (node: Container): Mesh | undefined => {
      if (node instanceof Mesh) return node;
      for (const child of node.children) {
        const found = findMesh(child);
        if (found) return found;
      }
      return undefined;
    };

    const player = playMotion(motionScene, twoElementMotion);
    player.play("a", 0, {
      target: { kind: "element", id: "hero" },
      blend: 0,
    });
    player.play("b", 0, {
      target: { kind: "element", id: "sidekick" },
      blend: 0,
    });
    player.draw(200);

    const heroMeshBefore = findMesh(parents.get("hero")!);
    const sidekickMeshBefore = findMesh(parents.get("sidekick")!);
    expect(heroMeshBefore).toBeDefined();
    expect(sidekickMeshBefore).toBeDefined();

    // Switch only hero's picture; sidekick stays on sidekick-1.
    motionScene.shownPictures = new Map([
      ["element:hero", "hero-2"],
      ["element:sidekick", "sidekick-1"],
    ]);
    player.update(twoElementMotion);
    player.draw(250);

    const heroMeshAfter = findMesh(parents.get("hero")!);
    const sidekickMeshAfter = findMesh(parents.get("sidekick")!);
    expect(heroMeshAfter).toBeDefined();
    expect(heroMeshAfter).not.toBe(heroMeshBefore);
    expect(sidekickMeshAfter).toBe(sidekickMeshBefore);
    // Sidekick's active play continues at y = -80 without resetting.
    expect(sidekickMeshAfter!.geometry.positions[1]).toBeCloseTo(-80);
    player.destroy();
  });

  it("rebinds an element whose container or picture changes on same-document update() while keeping an unchanged element's mesh", () => {
    const sidekickVariant = {
      ...variant,
      id: "sidekick-1",
      assetId: "sidekick",
    };
    const twoScene = BuiltScene.parse({
      ...scene,
      hierarchy: {
        roots: ["hero", "sidekick", "reels", "bg"],
        elements: [
          ...scene.hierarchy.elements,
          {
            id: "sidekick",
            name: "sidekick",
            kind: "prop",
            assetId: "sidekick",
            variantId: "sidekick-1",
            children: ["sidekick-art"],
          },
          { id: "sidekick-art", name: "artwork", kind: "artwork" },
        ],
      },
      layouts: {
        landscape: {
          ...scene.layouts.landscape,
          placements: {
            ...scene.layouts.landscape.placements,
            sidekick: {
              position: { x: 100, y: 150 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            "sidekick-art": {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
          },
        },
      },
      variants: [variant, sidekickVariant],
    });
    const heroMove = { ...moveA };
    const doc: MotionDocument = {
      schemaVersion: 1,
      rigs: [
        motion.rigs[0]!,
        {
          ...motion.rigs[0]!,
          target: { kind: "element", id: "sidekick" },
          variant: sidekickVariant,
          parts: [{ ...motion.rigs[0]!.parts[0]!, pictureId: "sidekick-1" }],
        },
      ],
      clips: [
        heroMove,
        {
          ...moveB,
          id: "sidekick-b",
          name: "b",
          target: { kind: "element", id: "sidekick" },
        },
      ],
    };
    let heroParent = new Container();
    const heroRest = new Container();
    const sidekickParent = new Container();
    const sidekickRest = new Container();
    const pictures = new Map([
      ["hero-1", new Texture({ label: "hero-1-a" })],
      ["sidekick-1", new Texture({ label: "sidekick-1" })],
    ]);
    const layers = [
      {
        kind: "artwork" as const,
        transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
        tint: "#ffffff",
        opacity: 1,
      },
    ];
    const findMesh = (node: Container): Mesh | undefined => {
      if (node instanceof Mesh) return node;
      for (const child of node.children) {
        const found = findMesh(child);
        if (found) return found;
      }
      return undefined;
    };

    const player = playMotion(
      {
        layout: twoScene,
        pictures,
        front: () => new Container(),
        artwork: () => new Container(),
        rig: (rig) => {
          if (rig.target.kind !== "element") return undefined;
          return rig.target.id === "hero"
            ? { parent: heroParent, rest: heroRest, layers }
            : { parent: sidekickParent, rest: sidekickRest, layers };
        },
      },
      doc,
    );
    player.play("a", 0, { target: { kind: "element", id: "hero" }, blend: 0 });
    player.play("b", 0, {
      target: { kind: "element", id: "sidekick" },
      blend: 0,
    });
    player.draw(200);

    const oldHeroParent = heroParent;
    const sidekickMeshBefore = findMesh(sidekickParent);
    expect(findMesh(oldHeroParent)).toBeDefined();
    expect(sidekickMeshBefore).toBeDefined();

    // Replace hero's parent container and call update() with the same document object.
    heroParent = new Container();
    player.update(doc);
    player.draw(250);

    expect(findMesh(oldHeroParent)).toBeUndefined();
    const heroMeshAfterContainer = findMesh(heroParent);
    expect(heroMeshAfterContainer).toBeDefined();
    expect(findMesh(sidekickParent)).toBe(sidekickMeshBefore);

    // Replace hero's texture in pictures and edit clip strength in place on the same doc.
    const nextTex = new Texture({ label: "hero-1-b" });
    pictures.set("hero-1", nextTex);
    heroMove.strength = 0.5;
    player.update(doc);
    player.draw(300);

    const heroMeshAfterTex = findMesh(heroParent);
    expect(heroMeshAfterTex).toBeDefined();
    expect(heroMeshAfterTex).not.toBe(heroMeshAfterContainer);
    expect(heroMeshAfterTex!.texture).toBe(nextTex);
    expect(heroMeshAfterTex!.geometry.positions[0]).toBeCloseTo(50);
    expect(findMesh(sidekickParent)).toBe(sidekickMeshBefore);
    player.destroy();
  });

  it("keeps a still-running play in charge when an earlier equal-start play ends, with and without forget", () => {
    const shortMove: Clip = {
      kind: "movement",
      id: "short-10",
      name: "short",
      target: { kind: "element", id: "hero" },
      length: 100,
      hold: 0,
      strength: 1,
      easing: "even",
      whole: [
        { at: 0, pose: [10, 0, 0, 1, 1] },
        { at: 1, pose: [10, 0, 0, 1, 1] },
      ],
      bones: [],
    };
    const longMove: Clip = {
      kind: "movement",
      id: "long-30",
      name: "long",
      target: { kind: "element", id: "hero" },
      length: 1000,
      hold: 0,
      strength: 1,
      easing: "even",
      whole: [
        { at: 0, pose: [30, 0, 0, 1, 1] },
        { at: 1, pose: [30, 0, 0, 1, 1] },
      ],
      bones: [],
    };
    const doc: MotionDocument = {
      schemaVersion: 1,
      rigs: motion.rigs,
      clips: [shortMove, longMove],
    };

    for (const doForget of [false, true]) {
      const rigParent = new Container();
      const player = playMotion(
        {
          layout: scene,
          pictures: new Map([["hero-1", new Texture({ label: "hero-1" })]]),
          front: () => new Container(),
          artwork: () => new Container(),
          rig: () => ({
            parent: rigParent,
            rest: new Container(),
            layers: [
              {
                kind: "artwork",
                transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
                tint: "#ffffff",
                opacity: 1,
              },
            ],
          }),
        },
        doc,
      );
      const xOf = () => {
        const search = (node: Container): Mesh | undefined => {
          if (node instanceof Mesh) return node;
          for (const child of node.children) {
            const found = search(child);
            if (found) return found;
          }
          return undefined;
        };
        const mesh = search(rigParent);
        return mesh && mesh.geometry instanceof MeshGeometry
          ? mesh.geometry.positions[0]
          : undefined;
      };

      player.play("short", 0, { target: { kind: "element", id: "hero" } });
      player.play("long", 0, { target: { kind: "element", id: "hero" } });
      for (const t of [0, 50, 99, 100, 101, 150, 500]) {
        if (doForget) player.forget(t);
        player.draw(t);
        const expected = momentAt(doc, longMove, t, {
          earlier: [{ clip: shortMove, start: 0, end: 100 }],
        });
        expect(xOf(), `forget=${doForget} t=${t}`).toBeCloseTo(
          expected!.whole.tx,
          5,
        );
        expect(xOf(), `forget=${doForget} t=${t}`).toBeCloseTo(30, 5);
      }
      player.destroy();
    }
  });

  it("matches momentAt across a fixed-seed random run of overlapping plays with equal and different starts, ends, and blends", () => {
    const makeMove = (
      id: string,
      x: number,
      y: number,
      length: number,
    ): Movement => ({
      kind: "movement",
      id,
      name: id,
      target: { kind: "element", id: "hero" },
      length,
      hold: 0,
      strength: 1,
      easing: "even",
      whole: [
        { at: 0, pose: [x, y, 0, 1, 1] },
        { at: 1, pose: [x + 20, y - 10, 0, 1, 1] },
      ],
      bones: [],
    });
    const clips = [
      makeMove("m0", 10, 0, 100),
      makeMove("m1", 30, 15, 300),
      makeMove("m2", -25, 40, 150),
      makeMove("m3", 55, -20, 600),
      makeMove("m4", -10, -35, 80),
      makeMove("m5", 40, 25, 220),
    ];
    const doc: MotionDocument = {
      schemaVersion: 1,
      rigs: motion.rigs,
      clips,
    };

    let seed = 0x51a7c0de;
    const nextInt = (max: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % max;
    };

    const rigParent = new Container();
    const player = playMotion(
      {
        layout: scene,
        pictures: new Map([["hero-1", new Texture({ label: "hero-1" })]]),
        front: () => new Container(),
        artwork: () => new Container(),
        rig: () => ({
          parent: rigParent,
          rest: new Container(),
          layers: [
            {
              kind: "artwork",
              transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
              tint: "#ffffff",
              opacity: 1,
            },
          ],
        }),
      },
      doc,
    );
    const posOf = (): [number, number] | undefined => {
      const search = (node: Container): Mesh | undefined => {
        if (node instanceof Mesh) return node;
        for (const child of node.children) {
          const found = search(child);
          if (found) return found;
        }
        return undefined;
      };
      const mesh = search(rigParent);
      return mesh && mesh.geometry instanceof MeshGeometry
        ? [mesh.geometry.positions[0]!, mesh.geometry.positions[1]!]
        : undefined;
    };

    type Rec = {
      clip: (typeof clips)[number];
      start: number;
      end: number;
      blend: number;
    };
    const history: Rec[] = [];
    const blends = [0, 60, 120, 240];

    // Schedule 30 plays with equal and different starts, different ends, timed stops, and mixed blends.
    let now = 0;
    let sameStartRun = 0;
    let maxEnd = 0;
    let equalStartPairs = 0;
    for (let i = 0; i < 30; i++) {
      // ~35% chance of sharing the exact start time with the previous play (up to 2 in a row).
      if (i > 0 && (sameStartRun >= 1 || nextInt(100) >= 35)) {
        now += 90 + nextInt(150);
        sameStartRun = 0;
      } else if (i > 0) {
        sameStartRun++;
        equalStartPairs++;
      }
      const eligible = clips.filter((c) => now + clipEnd(c) >= maxEnd);
      const clip = eligible[nextInt(eligible.length)]!;
      const blend = blends[nextInt(blends.length)]!;
      const id = player.play(clip.name, now, {
        target: { kind: "element", id: "hero" },
        blend,
      });
      expect(id).toBeDefined();
      let end = now + clipEnd(clip);
      // 30% chance of an early timed stop that does not end before an earlier play.
      const minStop = Math.max(now + 25, maxEnd);
      if (nextInt(100) < 30 && minStop < end) {
        const stopAt = minStop + nextInt(end - minStop);
        player.stop(id!, stopAt);
        end = stopAt;
      }
      maxEnd = Math.max(maxEnd, end);
      history.push({ clip, start: now, end, blend });
    }
    expect(equalStartPairs).toBeGreaterThan(0);

    const maxTime = maxEnd + 200;
    let steps = 0;
    for (let t = 0; t <= maxTime; t += 15) {
      player.forget(t);
      player.draw(t);
      const actual = posOf()!;

      // Find the winning active clip at time `t` in play order.
      let winIdx = -1;
      for (let i = history.length - 1; i >= 0; i--) {
        const rec = history[i]!;
        if (rec.start <= t && t < rec.end) {
          winIdx = i;
          break;
        }
      }
      if (winIdx < 0) {
        expect(actual[0], `rest x at t=${t}`).toBeCloseTo(0, 4);
        expect(actual[1], `rest y at t=${t}`).toBeCloseTo(0, 4);
      } else {
        const win = history[winIdx]!;
        const earlier = history
          .slice(0, winIdx)
          .filter((h) => h.start <= win.start)
          .map((h) => ({
            clip: h.clip,
            start: h.start - win.start,
            end: h.end - win.start,
            blend: h.blend,
          }));
        const expected = momentAt(doc, win.clip, t - win.start, {
          earlier,
          blend: win.blend,
        });
        expect(actual[0], `x at t=${t}`).toBeCloseTo(expected!.whole.tx, 4);
        expect(actual[1], `y at t=${t}`).toBeCloseTo(expected!.whole.ty, 4);
      }
      steps++;
    }
    expect(steps).toBeGreaterThan(200);
    player.destroy();
  });

  function setupEasePlayer(
    extraClips: Clip[] = [],
    extraRigs: MotionDocument["rigs"] = [],
  ) {
    const moveRamp: Movement = {
      kind: "movement",
      id: "move-ramp",
      name: "ramp",
      target: { kind: "element", id: "hero" },
      length: 1000,
      hold: 0,
      strength: 1,
      easing: "even",
      whole: [
        { at: 0, pose: [0, 0, 0, 1, 1] },
        { at: 1, pose: [200, 0, 0, 1, 1] },
      ],
      bones: [],
    };
    const doc: MotionDocument = {
      schemaVersion: 1,
      rigs: [
        {
          target: { kind: "element", id: "hero" },
          variant,
          bones: [{ id: "root", name: "root", joint: { x: 50, y: 50 } }],
          parts: [
            {
              id: "body",
              pictureId: "hero-1",
              region: { x: 0, y: 0, width: 100, height: 100 },
              mesh: {
                vertices: [
                  [0, 0, [["root", 1]]],
                  [100, 0, [["root", 1]]],
                  [100, 100, [["root", 1]]],
                  [0, 100, [["root", 1]]],
                ],
                indices: [0, 1, 2, 0, 2, 3],
              },
            },
          ],
        },
        ...extraRigs,
      ],
      clips: [moveA, moveB, moveRamp, particlesClip, ...extraClips],
    };
    const rigParent = new Container();
    const heroRest = new Container();
    const symParent = new Container();
    const symRest = new Container();
    const front = new Container();
    const tex = new Texture({ label: "hero-1" });
    const player = playMotion(
      {
        layout: scene,
        pictures: new Map([
          ["hero-1", tex],
          ["sym-1", tex],
          ["head-closed", tex],
        ]),
        front: () => front,
        artwork: () => new Container(),
        rig: (rig) => ({
          parent: rig.target.kind === "symbol" ? symParent : rigParent,
          rest: rig.target.kind === "symbol" ? symRest : heroRest,
          layers: [
            {
              kind: "artwork",
              transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
              tint: "#ffffff",
              opacity: 1,
            },
          ],
        }),
      },
      doc,
    );
    const posOf = (
      container: Container = rigParent,
    ): [number, number] | undefined => {
      const search = (node: Container): Mesh | undefined => {
        if (node instanceof Mesh) return node;
        for (const child of node.children) {
          const found = search(child);
          if (found) return found;
        }
        return undefined;
      };
      const mesh = search(container);
      return mesh && mesh.geometry instanceof MeshGeometry
        ? [mesh.geometry.positions[0]!, mesh.geometry.positions[1]!]
        : undefined;
    };
    return {
      doc,
      player,
      rigParent,
      heroRest,
      symParent,
      symRest,
      front,
      posOf,
    };
  }

  it("eases a lone stopped movement to rest at 0, 40, 80, 120 and 121 ms and draws backwards identically", () => {
    const { player, posOf } = setupEasePlayer();
    const id = player.play("ramp", 0, {
      target: { kind: "element", id: "hero" },
    })!;
    player.stop(id, 400);
    // At t=400, ramp (even easing = smoothstep) is at 0.352 * 200 = 70.4.
    const atStop = 70.4;
    const expected: [number, number][] = [
      [400, atStop],
      [440, (atStop * 2) / 3],
      [480, atStop / 3],
      [520, 0],
      [521, 0],
    ];
    for (const [t, x] of expected) {
      player.draw(t);
      expect(posOf()?.[0], `forward t=${t}`).toBeCloseTo(x, 4);
    }
    for (const [t, x] of [...expected].reverse()) {
      player.draw(t);
      expect(posOf()?.[0], `backward t=${t}`).toBeCloseTo(x, 4);
    }
    player.destroy();
  });

  it("blends a new clip started 60 ms after a stop without any jump", () => {
    const { player, posOf } = setupEasePlayer();
    const id = player.play("a", 0, {
      target: { kind: "element", id: "hero" },
    })!;
    player.stop(id, 400);
    player.play("b", 460, { target: { kind: "element", id: "hero" } });
    player.draw(459.999);
    const before = posOf()!;
    player.draw(460);
    const atStart = posOf()!;
    expect(atStart[0]).toBeCloseTo(before[0], 2);
    expect(atStart[1]).toBeCloseTo(before[1], 2);
    expect(atStart[0]).toBeCloseTo(50, 2);
    player.draw(490);
    const mid = posOf()!;
    expect(mid[0]).toBeCloseTo(18.75, 2);
    expect(mid[1]).toBeCloseTo(-20, 2);
    player.destroy();
  });

  it("eases from the blended pose when stopped during an earlier blend", () => {
    const { player, posOf } = setupEasePlayer();
    player.play("a", 0, { target: { kind: "element", id: "hero" } });
    const idB = player.play("b", 300, {
      target: { kind: "element", id: "hero" },
      blend: 120,
    })!;
    // Stop b at 360 (50% a [100,0] + 50% b [0,-80] = [50, -40]).
    // Wait: a is still playing, so b eases into a! To test easing to rest from a blend, a must end at 300.
    player.stop(idB, 360);
    player.draw(360);
    // While a is still playing, b eases back into a, not rest.
    expect(posOf()![0]).toBeCloseTo(50, 2);
    player.destroy();

    const p2 = setupEasePlayer([
      {
        ...moveA,
        id: "short-a",
        name: "short-a",
        length: 300,
      },
    ]);
    p2.player.play("short-a", 0, { target: { kind: "element", id: "hero" } });
    const idB2 = p2.player.play("b", 300, {
      target: { kind: "element", id: "hero" },
      blend: 120,
    })!;
    p2.player.stop(idB2, 360);
    p2.player.draw(360);
    expect(p2.posOf()![0]).toBeCloseTo(50, 2);
    expect(p2.posOf()![1]).toBeCloseTo(-40, 2);
    p2.player.draw(420);
    expect(p2.posOf()![0]).toBeCloseTo(25, 2);
    expect(p2.posOf()![1]).toBeCloseTo(-20, 2);
    p2.player.draw(480);
    expect(p2.posOf()![0]).toBeCloseTo(0, 4);
    expect(p2.posOf()![1]).toBeCloseTo(0, 4);
    p2.player.destroy();
  });

  it("handles stopping twice, immediate stop(id) during easing, and stop at/after natural end", () => {
    const { player, posOf } = setupEasePlayer();
    const id1 = player.play("a", 0, {
      target: { kind: "element", id: "hero" },
    })!;
    player.stop(id1, 400);
    player.stop(id1, 500); // later stop ignored
    player.draw(460);
    expect(posOf()![0]).toBeCloseTo(50, 2);
    player.stop(id1, 300); // earlier stop wins
    player.draw(360);
    expect(posOf()![0]).toBeCloseTo(50, 2);
    player.stop(id1); // immediate cut during easing
    player.draw(360);
    expect(posOf()![0]).toBeCloseTo(0, 4);

    // Stop at natural end (1000) and after it (1200): no ease.
    const id2 = player.play("a", 0, {
      target: { kind: "element", id: "hero" },
    })!;
    player.stop(id2, 1000);
    player.draw(1040);
    expect(posOf()![0]).toBeCloseTo(0, 4);

    const id3 = player.play("a", 0, {
      target: { kind: "element", id: "hero" },
    })!;
    player.stop(id3, 1200);
    player.draw(1240);
    expect(posOf()![0]).toBeCloseTo(0, 4);
    player.destroy();
  });

  it("respects strength 0 and 0.5 while easing", () => {
    const { player, posOf } = setupEasePlayer();
    const id0 = player.play("a", 0, {
      target: { kind: "element", id: "hero" },
      strength: 0,
    })!;
    player.stop(id0, 400);
    player.draw(440);
    expect(posOf()![0]).toBeCloseTo(0, 4);
    player.stop(id0);

    const idHalf = player.play("a", 0, {
      target: { kind: "element", id: "hero" },
      strength: 0.5,
    })!;
    player.stop(idHalf, 400);
    player.draw(400);
    expect(posOf()![0]).toBeCloseTo(50, 2);
    player.draw(460);
    expect(posOf()![0]).toBeCloseTo(25, 2);
    player.draw(520);
    expect(posOf()![0]).toBeCloseTo(0, 4);
    player.destroy();
  });

  it("eases movement blocks of two subjects in a stopped sequence while ending effects at the stop", () => {
    const symMove: Movement = {
      kind: "movement",
      id: "sym-move",
      name: "sym-move",
      target: { kind: "symbol", id: "a" },
      length: 1000,
      hold: 0,
      strength: 1,
      easing: "even",
      whole: [
        { at: 0, pose: [0, 60, 0, 1, 1] },
        { at: 1, pose: [0, 60, 0, 1, 1] },
      ],
      bones: [],
    };
    const seq: Sequence = {
      kind: "sequence",
      id: "seq-two",
      name: "seq-two",
      length: 1000,
      markers: [],
      blocks: [
        { id: "b-hero", clipId: moveA.id, start: 0, length: 1000 },
        {
          id: "b-sym",
          clipId: symMove.id,
          start: 0,
          length: 1000,
          place: { kind: "reel", column: 0, row: 0 },
        },
        { id: "b-fx", clipId: particlesClip.id, start: 0, length: 1000 },
      ],
    };
    const { player, symParent, symRest, front, posOf } = setupEasePlayer(
      [symMove, seq],
      [
        {
          target: { kind: "symbol", id: "a" },
          variant: { ...variant, id: "sym-1" },
          bones: [{ id: "root", name: "root", joint: { x: 50, y: 50 } }],
          parts: [
            {
              id: "body",
              pictureId: "sym-1",
              region: { x: 0, y: 0, width: 100, height: 100 },
              mesh: {
                vertices: [
                  [0, 0, [["root", 1]]],
                  [100, 0, [["root", 1]]],
                  [100, 100, [["root", 1]]],
                  [0, 100, [["root", 1]]],
                ],
                indices: [0, 1, 2, 0, 2, 3],
              },
            },
          ],
        },
      ],
    );
    const id = player.play("seq-two", 0)!;
    player.draw(200);
    expect(front.children.some((c) => c.visible)).toBe(true);
    expect(symRest.renderable).toBe(false);

    player.stop(id, 400);
    player.draw(460);
    expect(posOf()![0]).toBeCloseTo(50, 2);
    expect(posOf(symParent)![1]).toBeCloseTo(30, 2);
    expect(symRest.renderable).toBe(false);
    expect(front.children.every((c) => !c.visible)).toBe(true);

    player.draw(520);
    expect(posOf()![0]).toBeCloseTo(0, 4);
    expect(symRest.renderable).toBe(true);
    player.destroy();
  });

  it("keeps a stopped play across forget during easing and drops it after, and preserves it across update", () => {
    const { doc, player, posOf } = setupEasePlayer();
    const id = player.play("a", 0, {
      target: { kind: "element", id: "hero" },
    })!;
    player.stop(id, 400);
    player.forget(460);
    player.draw(460);
    expect(posOf()![0]).toBeCloseTo(50, 2);

    player.update(doc);
    player.draw(490);
    expect(posOf()![0]).toBeCloseTo(25, 2);

    player.forget(520);
    player.draw(460);
    expect(posOf()![0]).toBeCloseTo(0, 4);
    player.destroy();
  });

  it("switches a part picture back to resting picture at the stop while easing", () => {
    const picMove: Movement = {
      kind: "movement",
      id: "pic-move",
      name: "pic-move",
      target: { kind: "element", id: "hero" },
      length: 1000,
      hold: 0,
      strength: 1,
      easing: "even",
      whole: [
        { at: 0, pose: [100, 0, 0, 1, 1] },
        { at: 1, pose: [100, 0, 0, 1, 1] },
      ],
      bones: [],
      pictures: [
        {
          partId: "body",
          keys: [
            { at: 0, picture: "closed" },
            { at: 1, picture: "closed" },
          ],
        },
      ],
    };
    const texRest = new Texture({ label: "hero-1" });
    const texClosed = new Texture({ label: "head-closed" });
    const rigParent = new Container();
    const doc: MotionDocument = {
      schemaVersion: 1,
      rigs: [
        {
          target: { kind: "element", id: "hero" },
          variant,
          bones: [{ id: "root", name: "root", joint: { x: 50, y: 50 } }],
          parts: [
            {
              id: "body",
              pictureId: "hero-1",
              pictures: { closed: { pictureId: "head-closed" } },
              region: { x: 0, y: 0, width: 100, height: 100 },
              mesh: {
                vertices: [
                  [0, 0, [["root", 1]]],
                  [100, 0, [["root", 1]]],
                  [100, 100, [["root", 1]]],
                  [0, 100, [["root", 1]]],
                ],
                indices: [0, 1, 2, 0, 2, 3],
              },
            },
          ],
        },
      ],
      clips: [picMove],
    };
    const player = playMotion(
      {
        layout: scene,
        pictures: new Map([
          ["hero-1", texRest],
          ["head-closed", texClosed],
        ]),
        front: () => new Container(),
        artwork: () => new Container(),
        rig: () => ({
          parent: rigParent,
          rest: new Container(),
          layers: [
            {
              kind: "artwork",
              transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
              tint: "#ffffff",
              opacity: 1,
            },
          ],
        }),
      },
      doc,
    );
    const meshOf = () => {
      const search = (node: Container): Mesh | undefined => {
        if (node instanceof Mesh) return node;
        for (const c of node.children) {
          const found = search(c);
          if (found) return found;
        }
        return undefined;
      };
      return search(rigParent)!;
    };
    const id = player.play("pic-move", 0, {
      target: { kind: "element", id: "hero" },
    })!;
    player.draw(300);
    expect(meshOf().texture).toBe(texClosed);
    player.stop(id, 400);
    player.draw(400);
    expect(meshOf().texture).toBe(texRest);
    player.draw(460);
    expect(meshOf().texture).toBe(texRest);
    expect(meshOf().geometry.positions[0]).toBeCloseTo(50, 2);
    player.destroy();
  });

  it("rebinds a symbol rig when its parent container changes", () => {
    const symMove: Movement = {
      kind: "movement",
      id: "sym-rebind",
      name: "sym-rebind",
      target: { kind: "symbol", id: "a" },
      length: 1000,
      hold: 0,
      strength: 1,
      easing: "even",
      whole: [
        { at: 0, pose: [40, 0, 0, 1, 1] },
        { at: 1, pose: [40, 0, 0, 1, 1] },
      ],
      bones: [],
    };
    const parent1 = new Container();
    const parent2 = new Container();
    let currentParent = parent1;
    const tex = new Texture({ label: "sym-1" });
    const player = playMotion(
      {
        layout: scene,
        pictures: new Map([["sym-1", tex]]),
        front: () => new Container(),
        artwork: () => new Container(),
        rig: () => ({
          parent: currentParent,
          rest: new Container(),
          layers: [
            {
              kind: "artwork",
              transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
              tint: "#ffffff",
              opacity: 1,
            },
          ],
        }),
      },
      {
        schemaVersion: 1,
        rigs: [
          {
            target: { kind: "symbol", id: "a" },
            variant: { ...variant, id: "sym-1" },
            bones: [{ id: "root", name: "root", joint: { x: 50, y: 50 } }],
            parts: [
              {
                id: "body",
                pictureId: "sym-1",
                region: { x: 0, y: 0, width: 100, height: 100 },
                mesh: {
                  vertices: [
                    [0, 0, [["root", 1]]],
                    [100, 0, [["root", 1]]],
                    [100, 100, [["root", 1]]],
                    [0, 100, [["root", 1]]],
                  ],
                  indices: [0, 1, 2, 0, 2, 3],
                },
              },
            ],
          },
        ],
        clips: [symMove],
      },
    );
    player.play("sym-rebind", 0, {
      target: { kind: "symbol", id: "a" },
      position: { column: 0, row: 0 },
    });
    player.draw(100);
    expect(parent1.children.length).toBeGreaterThan(0);
    expect(parent2.children.length).toBe(0);

    currentParent = parent2;
    player.play("sym-rebind", 150, {
      target: { kind: "symbol", id: "a" },
      position: { column: 0, row: 0 },
    });
    player.draw(200);
    expect(parent1.children.length).toBe(0);
    expect(parent2.children.length).toBeGreaterThan(0);
    player.destroy();
  });

  it("returns the ease-until time from stop(id, time) only when a movement eases", () => {
    const { player } = setupEasePlayer();
    const idMove = player.play("a", 0, {
      target: { kind: "element", id: "hero" },
    })!;
    expect(player.stop(idMove, 400)).toBe(520);
    expect(player.stop(idMove)).toBeUndefined();

    const idNatural = player.play("a", 0, {
      target: { kind: "element", id: "hero" },
    })!;
    expect(player.stop(idNatural, 1000)).toBeUndefined();

    const idZero = player.play("a", 0, {
      target: { kind: "element", id: "hero" },
      strength: 0,
    })!;
    expect(player.stop(idZero, 400)).toBeUndefined();

    const idFx = player.play("spark", 0)!;
    expect(player.stop(idFx, 200)).toBeUndefined();
    player.destroy();
  });

  it("does not bring back a hidden stopped movement when a newer clip ends by itself", () => {
    // Case 1: A plays, newer B starts over A, A is stopped while B shows, B ends by itself at 550.
    const shortB: Movement = {
      ...moveB,
      id: "short-b",
      name: "short-b",
      length: 350,
    };
    const { player, posOf } = setupEasePlayer([shortB]);
    const idA = player.play("a", 0, {
      target: { kind: "element", id: "hero" },
    })!;
    player.play("short-b", 200, {
      target: { kind: "element", id: "hero" },
    });
    player.stop(idA, 500);

    const checkForwardAndBack = (
      samples: readonly [number, number, number][],
    ) => {
      for (const [t, ex, ey] of samples) {
        player.draw(t);
        expect(posOf()![0], `forward x at ${t}`).toBeCloseTo(ex, 2);
        expect(posOf()![1], `forward y at ${t}`).toBeCloseTo(ey, 2);
      }
      for (const [t, ex, ey] of [...samples].reverse()) {
        player.draw(t);
        expect(posOf()![0], `backward x at ${t}`).toBeCloseTo(ex, 2);
        expect(posOf()![1], `backward y at ${t}`).toBeCloseTo(ey, 2);
      }
    };

    checkForwardAndBack([
      [499, 0, -80],
      [500, 0, -80],
      [549, 0, -80],
      [550, 0, 0],
      [551, 0, 0],
      [600, 0, 0],
    ]);
    player.destroy();

    // Case 2: A is stopped at 500, newer B starts at 520 and ends by itself at 550 (< 620).
    const tinyB: Movement = {
      ...moveB,
      id: "tiny-b",
      name: "tiny-b",
      length: 30,
    };
    const p2 = setupEasePlayer([tinyB]);
    const idA2 = p2.player.play("a", 0, {
      target: { kind: "element", id: "hero" },
    })!;
    p2.player.stop(idA2, 500);
    p2.player.play("tiny-b", 520, {
      target: { kind: "element", id: "hero" },
      blend: 0,
    });
    const samples2: readonly [number, number, number][] = [
      [499, 100, 0],
      [500, 100, 0],
      [519, (100 * 101) / 120, 0],
      [520, 0, -80],
      [549, 0, -80],
      [550, 0, 0],
      [551, 0, 0],
      [600, 0, 0],
    ];
    for (const [t, ex, ey] of samples2) {
      p2.player.draw(t);
      expect(p2.posOf()![0], `case2 forward x at ${t}`).toBeCloseTo(ex, 2);
      expect(p2.posOf()![1], `case2 forward y at ${t}`).toBeCloseTo(ey, 2);
    }
    for (const [t, ex, ey] of [...samples2].reverse()) {
      p2.player.draw(t);
      expect(p2.posOf()![0], `case2 backward x at ${t}`).toBeCloseTo(ex, 2);
      expect(p2.posOf()![1], `case2 backward y at ${t}`).toBeCloseTo(ey, 2);
    }
    p2.player.destroy();
  });

  it("does not call scene.rig on every draw for 15 playing symbols", () => {
    const symMove: Movement = {
      kind: "movement",
      id: "sym15",
      name: "sym15",
      target: { kind: "symbol", id: "a" },
      length: 1000,
      hold: 0,
      strength: 1,
      easing: "even",
      whole: [
        { at: 0, pose: [20, 0, 0, 1, 1] },
        { at: 1, pose: [20, 0, 0, 1, 1] },
      ],
      bones: [],
    };
    const tex = new Texture({ label: "sym-1" });
    let rigCalls = 0;
    const parents = Array.from({ length: 15 }, () => new Container());
    const player = playMotion(
      {
        layout: scene,
        pictures: new Map([["sym-1", tex]]),
        front: () => new Container(),
        artwork: () => new Container(),
        rig: (_rig, pos) => {
          rigCalls += 1;
          const idx = (pos?.column ?? 0) * 3 + (pos?.row ?? 0);
          return {
            parent: parents[idx]!,
            rest: new Container(),
            layers: [
              {
                kind: "artwork",
                transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
                tint: "#ffffff",
                opacity: 1,
              },
            ],
          };
        },
      },
      {
        schemaVersion: 1,
        rigs: [
          {
            target: { kind: "symbol", id: "a" },
            variant: { ...variant, id: "sym-1" },
            bones: [{ id: "root", name: "root", joint: { x: 50, y: 50 } }],
            parts: [
              {
                id: "body",
                pictureId: "sym-1",
                region: { x: 0, y: 0, width: 100, height: 100 },
                mesh: {
                  vertices: [
                    [0, 0, [["root", 1]]],
                    [100, 0, [["root", 1]]],
                    [100, 100, [["root", 1]]],
                    [0, 100, [["root", 1]]],
                  ],
                  indices: [0, 1, 2, 0, 2, 3],
                },
              },
            ],
          },
        ],
        clips: [symMove],
      },
    );
    for (let c = 0; c < 5; c++) {
      for (let r = 0; r < 3; r++) {
        player.play("sym15", 0, {
          target: { kind: "symbol", id: "a" },
          position: { column: c, row: r },
        });
      }
    }
    for (let frame = 0; frame < 10; frame++) {
      player.draw(frame * 16);
    }
    expect(rigCalls).toBe(15);
    player.destroy();
  });

  it("finding 1: does not jump when A and B both stop during A's return blend", () => {
    const moveNeg: Movement = {
      ...moveA,
      id: "move-neg",
      name: "neg",
      whole: [
        { at: 0, pose: [-100, 0, 0, 1, 1] },
        { at: 1, pose: [-100, 0, 0, 1, 1] },
      ],
    };
    const { player, posOf } = setupEasePlayer([moveNeg]);
    const idA = player.play("a", 0, {
      target: { kind: "element", id: "hero" },
    })!;
    const idB = player.play("neg", 100, {
      target: { kind: "element", id: "hero" },
    })!;
    player.stop(idB, 340);
    player.stop(idA, 400);

    player.draw(399.999);
    expect(posOf()![0]).toBeCloseTo(0, 1);
    for (const t of [400, 440, 480, 520]) {
      player.draw(t);
      expect(posOf()![0], `t=${t}`).toBeCloseTo(0, 2);
    }
    player.destroy();
  });

  it("finding 2: keeps movement history by each block's own start/end and treats an ended ease as over with or without forget", () => {
    // Part A: A (X=100) ends naturally at 300; sequence from 0 has block from 300 (X=0); sequence stopped at 360.
    const shortA: Movement = {
      ...moveA,
      id: "short-a2",
      name: "short-a2",
      length: 300,
    };
    const zeroMove: Movement = {
      ...moveA,
      id: "zero-m",
      name: "zero-m",
      whole: [
        { at: 0, pose: [0, 0, 0, 1, 1] },
        { at: 1, pose: [0, 0, 0, 1, 1] },
      ],
    };
    const seqFrom0: Sequence = {
      kind: "sequence",
      id: "seq-from-0",
      name: "seq-from-0",
      length: 1000,
      markers: [],
      blocks: [{ id: "b1", clipId: zeroMove.id, start: 300, length: 700 }],
    };
    const p1 = setupEasePlayer([shortA, zeroMove, seqFrom0]);
    p1.player.play("short-a2", 0, { target: { kind: "element", id: "hero" } });
    const seqId = p1.player.play("seq-from-0", 0)!;
    p1.player.stop(seqId, 360);
    p1.player.forget(419);
    p1.player.draw(419);
    expect(p1.posOf()![0]).toBeCloseTo((50 * 61) / 120, 1);
    p1.player.forget(420);
    p1.player.draw(420);
    expect(p1.posOf()![0]).toBeCloseTo(25, 1);
    p1.player.destroy();

    // Part B: A stopped at 400, B (-100) starts at 520: picture at 520 is -100 with history and after forget(520).
    const moveNeg: Movement = {
      ...moveA,
      id: "move-neg2",
      name: "neg2",
      whole: [
        { at: 0, pose: [-100, 0, 0, 1, 1] },
        { at: 1, pose: [-100, 0, 0, 1, 1] },
      ],
    };
    const p2 = setupEasePlayer([moveNeg]);
    const idA = p2.player.play("a", 0, {
      target: { kind: "element", id: "hero" },
    })!;
    p2.player.stop(idA, 400);
    p2.player.play("neg2", 520, { target: { kind: "element", id: "hero" } });
    p2.player.draw(520);
    const beforeForget = p2.posOf()![0];
    p2.player.forget(520);
    p2.player.draw(520);
    const afterForget = p2.posOf()![0];
    expect(beforeForget).toBeCloseTo(-100, 2);
    expect(afterForget).toBeCloseTo(-100, 2);
    p2.player.destroy();
  });

  it("finding 5 & negative time: returns -180 for a stop at -300 and eases strength-0 clip stopped mid-blend", () => {
    const { player, posOf } = setupEasePlayer();
    const negId = player.play("a", -500, {
      target: { kind: "element", id: "hero" },
    })!;
    expect(player.stop(negId, -300)).toBe(-180);
    player.clear();

    // 5(b): win (100) stopped at 450, land (strength 0) from 470 stopped at 510 -> returns 630 and reaches 0 at 630.
    const idWin = player.play("a", 0, {
      target: { kind: "element", id: "hero" },
    })!;
    expect(player.stop(idWin, 450)).toBe(570);
    const idLand = player.play("b", 470, {
      target: { kind: "element", id: "hero" },
      strength: 0,
    })!;
    expect(player.stop(idLand, 510)).toBe(630);
    player.draw(570);
    expect(posOf()![0]).toBeGreaterThan(5);
    player.draw(630);
    expect(posOf()![0]).toBeCloseTo(0, 4);
    player.destroy();
  });

  it("review-2 finding 1 & 2: quick stop chains > 4 never jump, five-movement blend is smooth, and forget preserves all future t >= time", () => {
    const heroT = { kind: "element" as const, id: "hero" };
    const symT = { kind: "symbol" as const, id: "a" };
    const c = (
      id: string,
      target: typeof heroT | typeof symT,
      x: number,
      length = 400,
    ): Movement => ({
      kind: "movement",
      id,
      name: id,
      target,
      length,
      hold: 0,
      strength: 1,
      easing: "even",
      whole: [
        { at: 0, pose: [x, 0, 0, 1, 1] },
        { at: 1, pose: [x, 0, 0, 1, 1] },
      ],
      bones: [],
    });
    const extraRigs: MotionDocument["rigs"] = [
      {
        target: symT,
        variant: { ...variant, id: "sym-1" },
        bones: [{ id: "root", name: "root", joint: { x: 50, y: 50 } }],
        parts: [
          {
            id: "body",
            pictureId: "sym-1",
            region: { x: 0, y: 0, width: 100, height: 100 },
            mesh: {
              vertices: [
                [0, 0, [["root", 1]]],
                [100, 0, [["root", 1]]],
                [100, 100, [["root", 1]]],
                [0, 100, [["root", 1]]],
              ],
              indices: [0, 1, 2, 0, 2, 3],
            },
          },
        ],
      },
    ];

    // 1a. A -100 0-40, B 100 10-50, C 0 70-90: continuous across 90 (no jump -18.5 -> 55.6).
    {
      const { player, posOf } = setupEasePlayer([
        c("A", heroT, -100),
        c("B", heroT, 100),
        c("C", heroT, 0),
      ]);
      const idA = player.play("A", 0, { target: heroT })!;
      const idB = player.play("B", 10, { target: heroT })!;
      const idC = player.play("C", 70, { target: heroT })!;
      player.stop(idA, 40);
      player.stop(idB, 50);
      player.stop(idC, 90);
      player.draw(89.999);
      const before90 = posOf()![0];
      player.draw(90);
      const at90 = posOf()![0];
      expect(Math.abs(at90 - before90)).toBeLessThan(0.1);
      player.destroy();
    }

    // 1b & 2a. A 100 0-100, B 0 120-140, C -100 160-180:
    // continuous across 160 (no jump 46.3 -> 0) and exact same at 180+ before/after forget(180).
    {
      const clips = [c("A", heroT, 100), c("B", heroT, 0), c("C", heroT, -100)];
      const runSchedule = () => {
        const ctx = setupEasePlayer(clips);
        const idA = ctx.player.play("A", 0, { target: heroT })!;
        const idB = ctx.player.play("B", 120, { target: heroT })!;
        const idC = ctx.player.play("C", 160, { target: heroT })!;
        ctx.player.stop(idA, 100);
        ctx.player.stop(idB, 140);
        ctx.player.stop(idC, 180);
        return ctx;
      };
      const ref = runSchedule();
      const kept = runSchedule();
      ref.player.draw(159.999);
      const before160 = ref.posOf()![0];
      ref.player.draw(160);
      const at160 = ref.posOf()![0];
      expect(Math.abs(at160 - before160)).toBeLessThan(0.1);

      kept.player.forget(180);
      for (let t = 180; t <= 320; t += 10) {
        ref.player.draw(t);
        kept.player.draw(t);
        expect(kept.posOf()![0], `t=${t}`).toBeCloseTo(ref.posOf()![0], 4);
      }
      ref.player.destroy();
      kept.player.destroy();
    }

    // 2b. Two-subject sequence stopped at 100; subject 1 covered 120-150 (natural end).
    // After forget(150), subject 1 stays at 0 (never revives at 58.333) while subject 2 finishes easing.
    {
      const sq: Sequence = {
        kind: "sequence",
        id: "sq",
        name: "sq",
        length: 400,
        markers: [],
        blocks: [
          { id: "b1", clipId: "H", start: 0, length: 400 },
          {
            id: "b2",
            clipId: "S",
            start: 0,
            length: 400,
            place: { kind: "reel", column: 0, row: 0 },
          },
        ],
      };
      const clips = [
        c("H", heroT, 100, 400),
        c("S", symT, 80, 400),
        c("short", heroT, 0, 30),
        sq,
      ];
      const runSchedule = () => {
        const ctx = setupEasePlayer(clips, extraRigs);
        const idSq = ctx.player.play("sq", 0)!;
        ctx.player.stop(idSq, 100);
        ctx.player.play("short", 120, { target: heroT });
        return ctx;
      };
      const ref = runSchedule();
      const kept = runSchedule();
      kept.player.forget(150);
      for (let t = 150; t <= 240; t += 5) {
        ref.player.draw(t);
        kept.player.draw(t);
        expect(kept.posOf()![0], `hero t=${t}`).toBeCloseTo(ref.posOf()![0], 4);
        expect(kept.posOf()![0], `hero rest t=${t}`).toBeCloseTo(0, 4);
        expect(kept.symRest.renderable, `sym rest t=${t}`).toBe(
          ref.symRest.renderable,
        );
      }
      ref.player.destroy();
      kept.player.destroy();
    }

    // 2c. Five overlapping movements give smooth 24.875 at 360 ms (no limit-of-four jump).
    {
      const { player, posOf } = setupEasePlayer([
        c("m1", heroT, 100, 300),
        c("m2", heroT, -100, 300),
        c("m3", heroT, 50, 180),
        c("m4", heroT, 0, 120),
        c("m5", heroT, -100, 120),
      ]);
      player.play("m1", 0, { target: heroT, blend: 120 });
      player.play("m2", 20, { target: heroT, blend: 120 });
      player.play("m3", 100, { target: heroT, blend: 120 });
      player.play("m4", 240, { target: heroT, blend: 400 });
      player.play("m5", 330, { target: heroT, blend: 400 });
      player.draw(360);
      expect(posOf()![0]).toBeCloseTo(24.875, 4);
      player.destroy();
    }

    // 2d. Long blend suppressed by an intermediate short clip: forget(354) must keep exact pose for all t >= 354.
    {
      const clips = [
        c("X", heroT, 100, 1000),
        c("cur", heroT, -100, 396),
        c("other", heroT, 0, 21),
      ];
      const runSchedule = () => {
        const ctx = setupEasePlayer(clips);
        ctx.player.play("X", 0, { target: heroT, blend: 0 });
        ctx.player.play("cur", 204, { target: heroT, blend: 240 });
        ctx.player.play("other", 212, { target: heroT, blend: 120 });
        return ctx;
      };
      const ref = runSchedule();
      const kept = runSchedule();
      kept.player.forget(354);
      for (let t = 354; t <= 800; t += 10) {
        ref.player.draw(t);
        kept.player.draw(t);
        expect(kept.posOf()![0], `t=${t}`).toBeCloseTo(ref.posOf()![0], 4);
      }
      ref.player.destroy();
      kept.player.destroy();
    }

    // 2e. forget(t) while a clip is active followed by stop(id, t) at the same time still eases.
    {
      const ctx = setupEasePlayer([c("A", heroT, 100, 900)]);
      const id = ctx.player.play("A", 0, { target: heroT })!;
      ctx.player.draw(450);
      ctx.player.forget(450);
      expect(ctx.player.stop(id, 450)).toBe(570);
      ctx.player.draw(510);
      expect(ctx.posOf()![0]).toBeCloseTo(50, 3);
      ctx.player.draw(570);
      expect(ctx.posOf()![0]).toBeCloseTo(0, 3);
      ctx.player.destroy();
    }

    // 2f. Batched cut(..., false) defers drawing until the final cut(..., true).
    {
      const ctx = setupEasePlayer([c("A", heroT, 100, 900)]);
      let drawSets = 0;
      let renderableVal = ctx.heroRest.renderable;
      Object.defineProperty(ctx.heroRest, "renderable", {
        get: () => renderableVal,
        set: (v: boolean) => {
          drawSets += 1;
          renderableVal = v;
        },
        configurable: true,
      });
      const id = ctx.player.play("A", 0, { target: heroT })!;
      ctx.player.draw(200);
      drawSets = 0;
      expect(ctx.player.stop(id, 200, false)).toBe(320);
      expect(drawSets).toBe(0);
      for (let i = 0; i < 29; i += 1) {
        expect(
          ctx.player.cut(
            heroT,
            220,
            { column: i % 5, row: Math.floor(i / 5) },
            false,
          ),
        ).toBeUndefined();
      }
      expect(drawSets).toBe(0);
      expect(ctx.player.cut(heroT, 220, undefined, true)).toBeUndefined();
      expect(drawSets).toBe(1);
      ctx.player.destroy();
    }
  });

  it("random seeded schedules: no unexpected jumps, deterministic forward/backward/forget, and rest at stop return", () => {
    const makeM = (
      id: string,
      target: { kind: "element"; id: string } | { kind: "symbol"; id: string },
      x0: number,
      x1: number,
      length: number,
    ): Movement => ({
      kind: "movement",
      id,
      name: id,
      target,
      length,
      hold: 0,
      strength: 1,
      easing: "even",
      whole: [
        { at: 0, pose: [x0, 0, 0, 1, 1] },
        { at: 0.25, pose: [x1, 0, 0, 1, 1] },
        { at: 1, pose: [x1, 0, 0, 1, 1] },
      ],
      bones: [],
    });
    const heroT = { kind: "element" as const, id: "hero" };
    const symT = { kind: "symbol" as const, id: "a" };
    // Smooth starts from 0 so blend > 0 starts never need exemption.
    const mHero = [
      makeM("h0", heroT, 0, 100, 400),
      makeM("h1", heroT, 0, -100, 300),
      makeM("h2", heroT, 0, 140, 500),
      makeM("h3", heroT, 0, 0, 350),
    ];
    const mSym = [
      makeM("s0", symT, 0, 80, 400),
      makeM("s1", symT, 0, -60, 280),
    ];
    const seqs: Sequence[] = [
      {
        kind: "sequence",
        id: "sq0",
        name: "sq0",
        length: 600,
        markers: [],
        blocks: [
          { id: "bh", clipId: "h0", start: 60, length: 400 },
          {
            id: "bs",
            clipId: "s0",
            start: 30,
            length: 360,
            place: { kind: "reel", column: 0, row: 0 },
          },
        ],
      },
      {
        kind: "sequence",
        id: "sq1",
        name: "sq1",
        length: 500,
        markers: [],
        blocks: [
          { id: "bh1", clipId: "h1", start: 0, length: 240 },
          { id: "bh2", clipId: "h0", start: 180, length: 300 },
        ],
      },
    ];
    const extraRigs: MotionDocument["rigs"] = [
      {
        target: symT,
        variant: { ...variant, id: "sym-1" },
        bones: [{ id: "root", name: "root", joint: { x: 50, y: 50 } }],
        parts: [
          {
            id: "body",
            pictureId: "sym-1",
            region: { x: 0, y: 0, width: 100, height: 100 },
            mesh: {
              vertices: [
                [0, 0, [["root", 1]]],
                [100, 0, [["root", 1]]],
                [100, 100, [["root", 1]]],
                [0, 100, [["root", 1]]],
              ],
              indices: [0, 1, 2, 0, 2, 3],
            },
          },
        ],
      },
    ];

    let seed = 0x13579bdf;
    const rand = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };
    const blends = [0, 60, 120, 240, 400];
    const strengths = [0, 0.5, 1];

    type SchedEntry = {
      kind: "hero" | "sym" | "seq";
      name: string;
      start: number;
      dur: number;
      blend: number;
      strength: number;
      stopMode: "timed" | "immediate" | "none";
      stopAt: number;
      blocks?: readonly { start: number; end: number }[];
    };

    for (let run = 0; run < 60; run++) {
      const count = 4 + rand(4);
      let cursor = 0;
      const sched: SchedEntry[] = [];
      let maxT = 0;
      for (let k = 0; k < count; k++) {
        cursor += rand(110);
        const pick = rand(mHero.length + mSym.length + seqs.length);
        const blend = blends[rand(blends.length)]!;
        const strength = strengths[rand(strengths.length)]!;
        let kind: SchedEntry["kind"];
        let name: string;
        let dur: number;
        let blocks: { start: number; end: number }[] | undefined;
        if (pick < mHero.length) {
          const c = mHero[pick]!;
          kind = "hero";
          name = c.name;
          dur = c.length;
        } else if (pick < mHero.length + mSym.length) {
          const c = mSym[pick - mHero.length]!;
          kind = "sym";
          name = c.name;
          dur = c.length;
        } else {
          const c = seqs[pick - mHero.length - mSym.length]!;
          kind = "seq";
          name = c.name;
          dur = c.length;
          blocks = c.blocks.map((b) => ({
            start: cursor + b.start,
            end: cursor + Math.min(b.start + b.length, c.length),
          }));
        }
        const modeRoll = rand(10);
        const stopMode: SchedEntry["stopMode"] =
          modeRoll < 6 ? "timed" : modeRoll === 6 ? "immediate" : "none";
        const stopAt =
          stopMode === "none"
            ? cursor + dur
            : cursor + 10 + rand(Math.max(1, dur - 10));
        sched.push({
          kind,
          name,
          start: cursor,
          dur,
          blend,
          strength,
          stopMode,
          stopAt,
          ...(blocks ? { blocks } : {}),
        });
        maxT = Math.max(maxT, cursor + dur + 160);
      }

      const buildPlayer = () =>
        setupEasePlayer([...mHero, ...mSym, ...seqs], extraRigs);

      // Part 1: Timed-stop schedule (continuous, reversible, exact rest, forget-invariant).
      const timedSched = sched.filter((s) => s.stopMode !== "immediate");
      const allowedJumps = new Set<number>();
      let maxLiveEnd = 0;
      const playAll = (ctx: ReturnType<typeof buildPlayer>) => {
        let localEaseEnd: number | undefined;
        for (const s of timedSched) {
          const id =
            s.kind === "hero"
              ? ctx.player.play(s.name, s.start, {
                  target: heroT,
                  blend: s.blend,
                  strength: s.strength,
                })!
              : s.kind === "sym"
                ? ctx.player.play(s.name, s.start, {
                    target: symT,
                    position: { column: 0, row: 0 },
                    blend: s.blend,
                    strength: s.strength,
                  })!
                : ctx.player.play(s.name, s.start, {
                    blend: s.blend,
                    strength: s.strength,
                  })!;
          const natEnd = s.start + s.dur;
          if (s.blend === 0) {
            allowedJumps.add(s.start);
            if (s.blocks) {
              for (const b of s.blocks) allowedJumps.add(b.start);
            }
          }
          if (s.stopMode === "timed") {
            const easeEnd = ctx.player.stop(id, s.stopAt);
            if (easeEnd !== undefined) {
              localEaseEnd = Math.max(localEaseEnd ?? -Infinity, easeEnd);
            }
            if (s.stopAt >= natEnd) allowedJumps.add(natEnd);
            if (s.blocks) {
              for (const b of s.blocks) {
                if (b.end <= s.stopAt) allowedJumps.add(b.end);
              }
            }
            maxLiveEnd = Math.max(maxLiveEnd, Math.min(natEnd, s.stopAt));
          } else {
            allowedJumps.add(natEnd);
            if (s.blocks) {
              for (const b of s.blocks) allowedJumps.add(b.end);
            }
            maxLiveEnd = Math.max(maxLiveEnd, natEnd);
          }
        }
        return localEaseEnd;
      };

      const ref = buildPlayer();
      const lastEaseEnd = playAll(ref);

      const times: number[] = [];
      for (let t = 0; t <= maxT; t += 2) times.push(t);
      const forwardHero: number[] = [];
      const forwardSym: number[] = [];

      for (let i = 0; i < times.length; i++) {
        const t = times[i]!;
        ref.player.draw(t);
        const hx = ref.posOf()![0];
        const sx = ref.symRest.renderable
          ? 0
          : (ref.posOf(ref.symParent)?.[0] ?? 0);
        if (i > 0) {
          const prevT = times[i - 1]!;
          const nearAllowed = [...allowedJumps].some(
            (jt) => jt >= prevT && jt <= t,
          );
          if (!nearAllowed) {
            expect(
              Math.abs(hx - forwardHero[i - 1]!),
              `run=${run} hero jump ${prevT}->${t}: ${forwardHero[i - 1]} -> ${hx}`,
            ).toBeLessThan(12);
            expect(
              Math.abs(sx - forwardSym[i - 1]!),
              `run=${run} sym jump ${prevT}->${t}: ${forwardSym[i - 1]} -> ${sx}`,
            ).toBeLessThan(12);
          }
        }
        forwardHero.push(hx);
        forwardSym.push(sx);
      }

      // Backward must match forward identically.
      for (let i = times.length - 1; i >= 0; i--) {
        const t = times[i]!;
        ref.player.draw(t);
        const hx = ref.posOf()![0];
        const sx = ref.symRest.renderable
          ? 0
          : (ref.posOf(ref.symParent)?.[0] ?? 0);
        expect(hx, `run=${run} backward hero t=${t}`).toBeCloseTo(
          forwardHero[i]!,
          3,
        );
        expect(sx, `run=${run} backward sym t=${t}`).toBeCloseTo(
          forwardSym[i]!,
          3,
        );
      }

      // Rest check at the latest end/easeEnd.
      const restAt = Math.max(maxLiveEnd, lastEaseEnd ?? -Infinity);
      if (Number.isFinite(restAt)) {
        ref.player.draw(restAt);
        expect(
          ref.posOf()![0],
          `run=${run} hero rest at ${restAt}`,
        ).toBeCloseTo(0, 3);
        expect(ref.symRest.renderable, `run=${run} sym rest at ${restAt}`).toBe(
          true,
        );
      }

      // Forget at checkpoints must preserve the exact picture for EVERY future t >= forgetAt.
      const checkpoints = [
        Math.floor(maxT * 0.2),
        Math.floor(maxT * 0.4),
        Math.floor(maxT * 0.6),
      ];
      for (const forgetAt of checkpoints) {
        const fp = buildPlayer();
        playAll(fp);
        fp.player.forget(forgetAt);
        for (let i = 0; i < times.length; i++) {
          const t = times[i]!;
          if (t < forgetAt) continue;
          fp.player.draw(t);
          const hx = fp.posOf()![0];
          const sx = fp.symRest.renderable
            ? 0
            : (fp.posOf(fp.symParent)?.[0] ?? 0);
          expect(hx, `run=${run} forget(${forgetAt}) hero t=${t}`).toBeCloseTo(
            forwardHero[i]!,
            3,
          );
          expect(sx, `run=${run} forget(${forgetAt}) sym t=${t}`).toBeCloseTo(
            forwardSym[i]!,
            3,
          );
        }
        fp.player.destroy();
      }
      ref.player.destroy();

      // Part 2: Immediate stops executed at their own time never jump outside allowed times.
      if (sched.some((s) => s.stopMode === "immediate")) {
        const live = buildPlayer();
        const immAllowed = new Set<number>();
        const started: { s: SchedEntry; id: number; stopped: boolean }[] = [];
        for (const s of sched) {
          const id =
            s.kind === "hero"
              ? live.player.play(s.name, s.start, {
                  target: heroT,
                  blend: s.blend,
                  strength: s.strength,
                })!
              : s.kind === "sym"
                ? live.player.play(s.name, s.start, {
                    target: symT,
                    position: { column: 0, row: 0 },
                    blend: s.blend,
                    strength: s.strength,
                  })!
                : live.player.play(s.name, s.start, {
                    blend: s.blend,
                    strength: s.strength,
                  })!;
          const natEnd = s.start + s.dur;
          if (s.blend === 0) {
            immAllowed.add(s.start);
            if (s.blocks) for (const b of s.blocks) immAllowed.add(b.start);
          }
          if (s.stopMode === "timed") {
            live.player.stop(id, s.stopAt);
            if (s.stopAt >= natEnd) immAllowed.add(natEnd);
            if (s.blocks) {
              for (const b of s.blocks) {
                if (b.end <= s.stopAt) immAllowed.add(b.end);
              }
            }
          } else if (s.stopMode === "immediate") {
            immAllowed.add(s.stopAt);
          } else {
            immAllowed.add(natEnd);
            if (s.blocks) for (const b of s.blocks) immAllowed.add(b.end);
          }
          started.push({ s, id, stopped: false });
        }
        let prevH = 0;
        let prevS = 0;
        for (let i = 0; i < times.length; i++) {
          const t = times[i]!;
          for (const item of started) {
            if (
              item.s.stopMode === "immediate" &&
              !item.stopped &&
              t >= item.s.stopAt
            ) {
              item.stopped = true;
              live.player.stop(item.id);
            }
          }
          live.player.draw(t);
          const hx = live.posOf()![0];
          const sx = live.symRest.renderable
            ? 0
            : (live.posOf(live.symParent)?.[0] ?? 0);
          if (i > 0) {
            const prevT = times[i - 1]!;
            const nearAllowed = [...immAllowed].some(
              (jt) => jt >= prevT && jt <= t,
            );
            if (!nearAllowed) {
              expect(
                Math.abs(hx - prevH),
                `run=${run} imm hero jump ${prevT}->${t}: ${prevH} -> ${hx}`,
              ).toBeLessThan(12);
              expect(
                Math.abs(sx - prevS),
                `run=${run} imm sym jump ${prevT}->${t}: ${prevS} -> ${sx}`,
              ).toBeLessThan(12);
            }
          }
          prevH = hx;
          prevS = sx;
        }
        live.player.destroy();
      }
    }
  });
});
