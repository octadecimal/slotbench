import { Graphics, Mesh, MeshGeometry, Sprite } from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  roundedRectPerimeter,
  type Shape,
} from "mechanaria-engine-core/systems/frontend/stage";
import { BoxLayer } from "./draw-boxes.ts";

describe("BoxLayer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("destroys cached stamp textures when its container is destroyed on game removal", () => {
    const fills: string[] = [];
    const roundRects: unknown[][] = [];
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn(),
      beginPath: vi.fn(),
      roundRect: (...args: unknown[]) => roundRects.push(args),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      fill: (rule?: string) => fills.push(rule ?? "nonzero"),
      stroke: vi.fn(),
      createLinearGradient: () => ({ addColorStop: vi.fn() }),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      globalAlpha: 1,
      globalCompositeOperation: "source-over",
      shadowColor: "",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
    };
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ctx,
      }),
    });

    const layer = new BoxLayer(() => {});
    layer.draw([
      {
        shape: "stamp",
        key: "test-stamp",
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        x: 10,
        y: 10,
        shapes: [
          {
            shape: "rectangle",
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            fill: {
              kind: "linear",
              x0: 0,
              y0: 0,
              x1: 100,
              y1: 100,
              stops: [
                { offset: 0, color: "#000000" },
                { offset: 1, color: "#ffffff" },
              ],
            },
            openings: [
              { shape: "rectangle", x: 20, y: 20, width: 30, height: 30 },
            ],
            shadow: {
              color: "#000000",
              opacity: 0.55,
              blur: 7,
              offsetY: 3,
            },
          },
        ],
      },
    ]);

    // Point 12: gradient rectangle with openings traces the opening, fills evenodd, and sets shadow.
    expect(roundRects).toHaveLength(2);
    expect(fills).toEqual(["evenodd"]);
    expect(ctx.shadowBlur).toBe(14);
    expect(ctx.shadowOffsetY).toBe(6);
    expect(ctx.shadowColor).toBe("rgba(0,0,0,0.55)");

    // Point 11: destroying the stage container destroys the cached stamp texture too.
    const sprite = layer.container.children.find(
      (c): c is Sprite => c instanceof Sprite,
    );
    expect(sprite).toBeDefined();
    const source = sprite!.texture.source;
    expect(source.destroyed).toBe(false);

    layer.container.destroy({ children: true });
    expect(source.destroyed).toBe(true);
  });

  it("traces running-light and reveal meshes along the rounded rectangle perimeter", () => {
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      globalAlpha: 1,
      globalCompositeOperation: "source-over",
      shadowColor: "",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
    };
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ctx,
      }),
    });

    const w = 100;
    const h = 100;
    const corner = 10;
    const per = roundedRectPerimeter(w, h, corner);
    expect(per).toBeCloseTo(2 * (80 + 80) + 2 * Math.PI * 10, 5);

    const layer = new BoxLayer(() => {});
    layer.draw([
      {
        shape: "stamp",
        key: "rev:100x100:#ffd34d",
        bounds: { x: -61, y: -61, width: 122, height: 122 },
        x: 50,
        y: 50,
        shapes: [
          {
            shape: "rectangle",
            x: -50,
            y: -50,
            width: w,
            height: h,
            corner,
            line: "#ffd34d",
            lineWidth: 6,
          },
        ],
        reveal: { width: w, height: h, corner, inset: 7, progress: 0.5 },
      },
      {
        shape: "rectangle",
        x: 0,
        y: 0,
        width: w,
        height: h,
        corner,
        line: "#ffffff",
        lineWidth: 3.2,
        dash: [per * 0.13, per * 0.87],
        dashOffset: -per * 0.25,
        opacity: 0.95,
        blend: "add",
        shadow: { color: "#ffd34d", opacity: 0.95, blur: 12 },
      },
    ]);

    const meshes = layer.container.children.filter(
      (c): c is Mesh => c instanceof Mesh,
    );
    expect(meshes).toHaveLength(2);
    // Reveal mesh at 50% stops at bottom-right (around y = +50) while start is at top-left (y = -50).
    const revPos = meshes[0]!.geometry.positions;
    expect(Math.min(...revPos)).toBeLessThan(-40);
    expect(Math.max(...revPos)).toBeGreaterThan(40);
    // Light mesh spans ~13% of the perimeter plus end halo padding (3 vertices across: inner, center, outer).
    expect(meshes[1]!.blendMode).toBe("normal");
    expect(meshes[1]!.geometry.positions.length).toBeLessThan(300);
  });

  it("redraws simple sheet when polygon opening moves without changing point count (A1)", () => {
    const drawn: unknown[] = [];
    const layer = new BoxLayer((_g, shape) => drawn.push(shape));
    const rectWithPoly = (dx: number) => ({
      shape: "rectangle" as const,
      x: 0,
      y: 0,
      width: 400,
      height: 300,
      fill: "#000000",
      opacity: 0.46,
      openings: [
        {
          shape: "polygon" as const,
          points: [
            { x: 10 + dx, y: 10 },
            { x: 110 + dx, y: 10 },
            { x: 110 + dx, y: 110 },
            { x: 10 + dx, y: 110 },
          ],
        },
      ],
    });
    const first = rectWithPoly(0);
    layer.draw([first]);
    expect(drawn).toHaveLength(1);
    // Same object reference skips redraw.
    layer.draw([first]);
    expect(drawn).toHaveLength(1);
    // Moved 4-point polygon opening must redraw.
    layer.draw([rectWithPoly(50)]);
    expect(drawn).toHaveLength(2);
  });

  it("paints running-light texture independent of first-frame opacity and avoids self-intersecting corners (A2)", () => {
    const w = 88;
    const h = 89;
    const corner = 12.32;
    const per = roundedRectPerimeter(w, h, corner);
    const makeLight = (opacity: number, shadowOpacity: number) => ({
      shape: "rectangle" as const,
      x: 0,
      y: 0,
      width: w,
      height: h,
      corner,
      line: "#ffffff",
      lineWidth: 3.2,
      dash: [per * 0.13, per * 0.87],
      dashOffset: -per * 0.18,
      opacity,
      blend: "add" as const,
      shadow: { color: "#ffe9b0", opacity: shadowOpacity, blur: 12 },
    });

    const collectMeshes = (root: BoxLayer["container"]): Mesh[] =>
      root.children.filter((c): c is Mesh => c instanceof Mesh);

    const layerPlayed = new BoxLayer(() => {});
    // First seen at tiny fade-in opacity, then at full strength.
    layerPlayed.draw([makeLight(0.01, 0.01)]);
    layerPlayed.draw([makeLight(0.95, 1.0)]);

    const layerDirect = new BoxLayer(() => {});
    layerDirect.draw([makeLight(0.95, 1.0)]);

    const meshPlayed = collectMeshes(layerPlayed.container)[0]!;
    const meshDirect = collectMeshes(layerDirect.container)[0]!;
    const resPlayed = meshPlayed.texture.source.resource as Uint8Array;
    const resDirect = meshDirect.texture.source.resource as Uint8Array;
    expect(Array.from(resPlayed)).toEqual(Array.from(resDirect));

    // Around the corner (halfStrip 18.4 > corner 12.32), no triangle may fold over with negative signed area.
    const pos = meshDirect.geometry.positions;
    const idx = meshDirect.geometry.indexBuffer.data as Uint32Array;
    let negCount = 0;
    let posCount = 0;
    for (let t = 0; t < idx.length; t += 3) {
      const i0 = idx[t]! * 2;
      const i1 = idx[t + 1]! * 2;
      const i2 = idx[t + 2]! * 2;
      const area =
        (pos[i1]! - pos[i0]!) * (pos[i2 + 1]! - pos[i0 + 1]!) -
        (pos[i1 + 1]! - pos[i0 + 1]!) * (pos[i2]! - pos[i0]!);
      if (area < -1e-4) negCount++;
      else if (area > 1e-4) posCount++;
    }
    expect(posCount).toBeGreaterThan(0);
    expect(negCount).toBe(0);
  });

  it("clips sheen mesh strictly inside rounded corners (B2)", () => {
    const layer = new BoxLayer(() => {});
    const x = 10;
    const y = 20;
    const w = 100;
    const h = 100;
    const r = 20;
    layer.draw([
      {
        shape: "rectangle",
        x,
        y,
        width: w,
        height: h,
        corner: r,
        fill: {
          kind: "linear",
          x0: x - 20,
          y0: y,
          x1: x + 60,
          y1: y + 20,
          stops: [
            { offset: 0, color: "#ffffff", opacity: 0 },
            { offset: 0.5, color: "#ffffff", opacity: 0.34 },
            { offset: 1, color: "#ffffff", opacity: 0 },
          ],
        },
        opacity: 1,
        blend: "add",
      },
    ]);

    const meshes = layer.container.children.filter(
      (c): c is Mesh => c instanceof Mesh,
    );
    expect(meshes).toHaveLength(1);
    const pos = meshes[0]!.geometry.positions;
    const cx = x + r;
    const cy = y + r;
    for (let i = 0; i < pos.length; i += 2) {
      const px = pos[i]!;
      const py = pos[i + 1]!;
      if (px < cx && py < cy) {
        expect(Math.hypot(px - cx, py - cy)).toBeLessThanOrEqual(r + 0.05);
      }
    }
  });

  it("destroys mesh geometries and buffers on resize replacement and layer destroy (B5)", () => {
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          save: vi.fn(),
          restore: vi.fn(),
          scale: vi.fn(),
          translate: vi.fn(),
          beginPath: vi.fn(),
          roundRect: vi.fn(),
          moveTo: vi.fn(),
          lineTo: vi.fn(),
          closePath: vi.fn(),
          fill: vi.fn(),
          stroke: vi.fn(),
          fillStyle: "",
          strokeStyle: "",
          lineWidth: 1,
          globalAlpha: 1,
          globalCompositeOperation: "source-over",
          shadowColor: "",
          shadowBlur: 0,
          shadowOffsetX: 0,
          shadowOffsetY: 0,
        }),
      }),
    });

    const layer = new BoxLayer(() => {});
    const w = 100;
    const h = 100;
    const r = 10;
    const per = roundedRectPerimeter(w, h, r);
    const light = (ratio: number) => ({
      shape: "rectangle" as const,
      x: 0,
      y: 0,
      width: w,
      height: h,
      corner: r,
      line: "#ffffff",
      lineWidth: 3.2,
      dash: [per * ratio, per * (1 - ratio)],
      dashOffset: 0,
      opacity: 0.95,
      blend: "add" as const,
      shadow: { color: "#ffd34d", opacity: 1, blur: 12 },
    });
    const collectMeshes = () =>
      layer.container.children.filter((c): c is Mesh => c instanceof Mesh);

    layer.draw([
      {
        shape: "stamp",
        key: "rev:100x100:#ffd34d",
        bounds: { x: -61, y: -61, width: 122, height: 122 },
        x: 50,
        y: 50,
        shapes: [],
        reveal: { width: w, height: h, corner: r, inset: 7, progress: 0.5 },
      },
      light(0.13),
      {
        shape: "rectangle",
        x: 0,
        y: 0,
        width: w,
        height: h,
        corner: r,
        fill: {
          kind: "linear",
          x0: 0,
          y0: 0,
          x1: 50,
          y1: 20,
          stops: [
            { offset: 0, color: "#ffffff", opacity: 0 },
            { offset: 0.5, color: "#ffffff", opacity: 0.34 },
            { offset: 1, color: "#ffffff", opacity: 0 },
          ],
        },
        opacity: 1,
        blend: "add",
      },
    ]);
    const initialMeshes = collectMeshes();
    expect(initialMeshes).toHaveLength(3);
    const oldLightGeo = initialMeshes[1]!.geometry;
    const oldLightBuffers = [...oldLightGeo.buffers, oldLightGeo.indexBuffer];

    // Changing dash ratio replaces light geometry without leaking an extra Mesh child.
    layer.draw([light(0.25)]);
    const afterResizeMeshes = collectMeshes();
    expect(afterResizeMeshes).toHaveLength(3);
    expect(oldLightBuffers.every((b) => b.destroyed)).toBe(true);

    const finalGeos = afterResizeMeshes.map((m) => m.geometry);
    const finalBuffers = finalGeos.flatMap((g) => [
      ...g.buffers,
      g.indexBuffer,
    ]);
    layer.destroy();
    expect(finalBuffers.every((b) => b.destroyed)).toBe(true);
  });

  it("draws additive shapes in front of normal shapes even after adding more normal shapes (B6)", () => {
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          save: vi.fn(),
          restore: vi.fn(),
          scale: vi.fn(),
          translate: vi.fn(),
          beginPath: vi.fn(),
          roundRect: vi.fn(),
          moveTo: vi.fn(),
          lineTo: vi.fn(),
          closePath: vi.fn(),
          fill: vi.fn(),
          stroke: vi.fn(),
          fillStyle: "",
          strokeStyle: "",
          lineWidth: 1,
          globalAlpha: 1,
          globalCompositeOperation: "source-over",
          shadowColor: "",
          shadowBlur: 0,
          shadowOffsetX: 0,
          shadowOffsetY: 0,
        }),
      }),
    });

    const layer = new BoxLayer(() => {});
    const stamp = (x: number) => ({
      shape: "stamp" as const,
      key: "box:100x100:#ffd34d",
      bounds: { x: -50, y: -50, width: 100, height: 100 },
      x,
      y: 50,
      shapes: [],
    });
    const per = roundedRectPerimeter(100, 100, 10);
    const light = (x: number) => ({
      shape: "rectangle" as const,
      x: x - 50,
      y: 0,
      width: 100,
      height: 100,
      corner: 10,
      line: "#ffffff",
      lineWidth: 3.2,
      dash: [per * 0.13, per * 0.87],
      dashOffset: 0,
      opacity: 0.95,
      blend: "add" as const,
      shadow: { color: "#ffd34d", opacity: 1, blur: 12 },
    });

    layer.draw([stamp(50), light(50)]);
    layer.draw([stamp(50), light(50), stamp(150), light(150)]);

    const order: string[] = [];
    const walk = (node: {
      children?: readonly unknown[];
      visible?: boolean;
    }) => {
      if (node.visible === false) return;
      if (node instanceof Sprite) order.push("sprite");
      else if (node instanceof Mesh) order.push("mesh");
      for (const c of node.children ?? []) {
        walk(c as { children?: readonly unknown[]; visible?: boolean });
      }
    };
    walk(layer.container);
    // All normal sprites must draw before any additive running-light mesh.
    expect(order).toEqual(["sprite", "sprite", "mesh", "mesh"]);
  });

  it("crops scaled glow stamps to an axis-aligned opening via sub-frame sprite without a stencil mask (A3)", () => {
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          save: vi.fn(),
          restore: vi.fn(),
          scale: vi.fn(),
          translate: vi.fn(),
          beginPath: vi.fn(),
          roundRect: vi.fn(),
          moveTo: vi.fn(),
          lineTo: vi.fn(),
          closePath: vi.fn(),
          fill: vi.fn(),
          stroke: vi.fn(),
          getImageData: (_x: number, _y: number, w: number, h: number) => ({
            data: new Uint8ClampedArray(w * h * 4),
          }),
          fillStyle: "",
          strokeStyle: "",
          lineWidth: 1,
          globalAlpha: 1,
          globalCompositeOperation: "source-over",
          shadowColor: "",
          shadowBlur: 0,
          shadowOffsetX: 0,
          shadowOffsetY: 0,
        }),
      }),
    });

    const layer = new BoxLayer(() => {});
    const opening = { x: 20, y: 10, width: 200, height: 150 };
    // Stamp centered near top edge of opening with scaleX=scaleY=1.2 overflows top by 30px before clipping.
    layer.draw([
      {
        shape: "stamp",
        key: "glow:100x100:#ffd34d:0.42",
        bounds: { x: -50, y: -50, width: 100, height: 100 },
        x: 60,
        y: 40,
        scaleX: 1.2,
        scaleY: 1.2,
        opacity: 0.8,
        clip: opening,
        shapes: [],
      },
    ]);

    expect(layer.container.mask ?? null).toBeNull();
    const sprites = layer.container.children.filter(
      (c): c is Sprite => c instanceof Sprite,
    );
    expect(sprites).toHaveLength(1);
    const sprite = sprites[0]!;
    expect(sprite.visible).toBe(true);
    // Unclipped box is [0, -20]..[120, 100]; clipped to [20, 10]..[220, 160] => [20, 10]..[120, 100].
    expect(sprite.position.x).toBeCloseTo(20, 3);
    expect(sprite.position.y).toBeCloseTo(10, 3);
    expect(sprite.width).toBeCloseTo(100, 2);
    expect(sprite.height).toBeCloseTo(90, 2);

    const source = sprite.texture.source;
    layer.destroy();
    expect(source.destroyed).toBe(true);
  });

  it("matches a fresh BoxLayer on every visible node across 300 seeded steps of all box kinds, clips, turns, resizes, and empty frames (B1)", () => {
    const canvasOps = new WeakMap<object, string[]>();
    vi.stubGlobal("document", {
      createElement: () => {
        const ops: string[] = [];
        const canvas = {
          width: 0,
          height: 0,
          getContext: () => {
            const ctx = {
              save: () => ops.push("save"),
              restore: () => ops.push("restore"),
              scale: (sx: number, sy: number) =>
                ops.push(`scale:${sx.toFixed(2)},${sy.toFixed(2)}`),
              translate: (tx: number, ty: number) =>
                ops.push(`tr:${tx.toFixed(2)},${ty.toFixed(2)}`),
              beginPath: () => ops.push("bp"),
              roundRect: (
                x: number,
                y: number,
                w: number,
                h: number,
                r: number,
              ) =>
                ops.push(
                  `rr:${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)},${r.toFixed(1)}`,
                ),
              ellipse: (x: number, y: number, rx: number, ry: number) =>
                ops.push(
                  `el:${x.toFixed(1)},${y.toFixed(1)},${rx.toFixed(1)},${ry.toFixed(1)}`,
                ),
              moveTo: (x: number, y: number) =>
                ops.push(`m:${x.toFixed(1)},${y.toFixed(1)}`),
              lineTo: (x: number, y: number) =>
                ops.push(`l:${x.toFixed(1)},${y.toFixed(1)}`),
              quadraticCurveTo: (
                cx: number,
                cy: number,
                x: number,
                y: number,
              ) =>
                ops.push(
                  `q:${cx.toFixed(1)},${cy.toFixed(1)},${x.toFixed(1)},${y.toFixed(1)}`,
                ),
              closePath: () => ops.push("cp"),
              fill: (rule?: string) =>
                ops.push(
                  `fill:${String(ctx.fillStyle)}:${rule ?? "nz"}:${ctx.globalAlpha.toFixed(2)}`,
                ),
              stroke: () =>
                ops.push(
                  `stroke:${String(ctx.strokeStyle)}:${ctx.lineWidth.toFixed(1)}:${ctx.shadowBlur.toFixed(1)}`,
                ),
              createLinearGradient: (
                x0: number,
                y0: number,
                x1: number,
                y1: number,
              ) => {
                const stops: string[] = [];
                return {
                  addColorStop: (o: number, c: string) =>
                    stops.push(`${o}:${c}`),
                  toString: () =>
                    `lg(${x0.toFixed(1)},${y0.toFixed(1)},${x1.toFixed(1)},${y1.toFixed(1)}:${stops.join(",")})`,
                };
              },
              createRadialGradient: (
                x0: number,
                y0: number,
                r0: number,
                x1: number,
                y1: number,
                r1: number,
              ) => {
                const stops: string[] = [];
                return {
                  addColorStop: (o: number, c: string) =>
                    stops.push(`${o}:${c}`),
                  toString: () =>
                    `rg(${x0.toFixed(1)},${y0.toFixed(1)},${r0.toFixed(1)},${x1.toFixed(1)},${y1.toFixed(1)},${r1.toFixed(1)}:${stops.join(",")})`,
                };
              },
              getImageData: (_x: number, _y: number, w: number, h: number) => {
                const data = new Uint8ClampedArray(w * h * 4);
                // Seed deterministic non-zero bytes from canvas size + ops so glow textures have distinct content.
                const seedByte = (w * 31 + h * 17 + ops.length) & 255;
                for (let i = 0; i < data.length; i += 4) {
                  data[i] = seedByte;
                  data[i + 1] = (seedByte + 40) & 255;
                  data[i + 2] = (seedByte + 80) & 255;
                  data[i + 3] = 200;
                }
                return { data };
              },
              fillStyle: "" as string | { toString(): string },
              strokeStyle: "" as string | { toString(): string },
              lineWidth: 1,
              globalAlpha: 1,
              globalCompositeOperation: "source-over",
              shadowColor: "",
              shadowBlur: 0,
              shadowOffsetX: 0,
              shadowOffsetY: 0,
            };
            return ctx;
          },
        };
        canvasOps.set(canvas, ops);
        return canvas;
      },
    });

    // Deterministic PRNG (Mulberry32)
    let seed = 0x5a4c0de;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T>(arr: readonly T[]): T =>
      arr[Math.floor(rand() * arr.length)]!;

    const round = (n: number) => Math.round(n * 1e4) / 1e4;

    const hashBytes = (bytes: Uint8Array): number => {
      let h = 0x811c9dc5;
      for (let i = 0; i < bytes.length; i++) {
        h ^= bytes[i]!;
        h = Math.imul(h, 0x01000193);
      }
      return h >>> 0;
    };

    const describeTextureSource = (source: {
      readonly pixelWidth: number;
      readonly pixelHeight: number;
      readonly width: number;
      readonly height: number;
      readonly alphaMode: string;
      readonly destroyed: boolean;
      readonly resource: unknown;
    }) => {
      const res = source.resource;
      const content =
        res instanceof Uint8Array
          ? `bytes:${res.length}:${hashBytes(res)}`
          : typeof res === "object" && res !== null && canvasOps.has(res)
            ? `canvas:${canvasOps.get(res)!.join(";")}`
            : `other:${String(res)}`;
      return {
        w: source.pixelWidth || source.width,
        h: source.pixelHeight || source.height,
        alphaMode: source.alphaMode,
        destroyed: source.destroyed,
        content,
      };
    };

    const drawSimpleOntoGraphics = (g: Graphics, s: Shape) => {
      if (s.shape === "rectangle") {
        if (s.corner) g.roundRect(s.x, s.y, s.width, s.height, s.corner);
        else g.rect(s.x, s.y, s.width, s.height);
        if (typeof s.fill === "string") {
          g.fill({ color: s.fill, alpha: s.opacity ?? 1 });
        }
        if (s.openings?.length) {
          for (const hole of s.openings) {
            if (hole.shape === "rectangle") {
              if (hole.corner) {
                g.roundRect(
                  hole.x,
                  hole.y,
                  hole.width,
                  hole.height,
                  hole.corner,
                );
              } else {
                g.rect(hole.x, hole.y, hole.width, hole.height);
              }
            } else {
              g.poly(hole.points.flatMap((p) => [p.x, p.y]));
            }
            g.cut();
          }
        }
        if (typeof s.line === "string") {
          g.stroke({
            color: s.line,
            width: s.lineWidth ?? 1,
            alpha: s.opacity ?? 1,
          });
        }
      } else if (s.shape === "polygon") {
        g.poly(s.points.flatMap((p) => [p.x, p.y]));
        if (typeof s.fill === "string") {
          g.fill({ color: s.fill, alpha: s.opacity ?? 1 });
        }
      } else if (s.shape === "ellipse") {
        g.ellipse(
          s.x + s.width / 2,
          s.y + s.height / 2,
          s.width / 2,
          s.height / 2,
        );
        if (typeof s.fill === "string") {
          g.fill({ color: s.fill, alpha: s.opacity ?? 1 });
        }
      }
    };

    const describeSheet = (g: Graphics) =>
      g.context.instructions.map((ins) => {
        const data = ins.data as {
          readonly style?: {
            readonly color?: number;
            readonly alpha?: number;
            readonly width?: number;
          };
          readonly hole?: {
            readonly instructions?: readonly {
              readonly action: string;
              readonly data: readonly unknown[];
            }[];
          };
          readonly path?: {
            readonly instructions?: readonly {
              readonly action: string;
              readonly data: readonly unknown[];
            }[];
          };
        };
        const formatValue = (v: unknown): unknown => {
          if (typeof v === "number") return round(v);
          if (
            v &&
            typeof v === "object" &&
            "instructions" in v &&
            Array.isArray(v.instructions)
          ) {
            return formatPath(
              v as {
                readonly instructions?: readonly {
                  readonly action: string;
                  readonly data: readonly unknown[];
                }[];
              },
            );
          }
          return v;
        };
        const formatPath = (path?: {
          readonly instructions?: readonly {
            readonly action: string;
            readonly data: readonly unknown[];
          }[];
        }): readonly {
          readonly action: string;
          readonly data: readonly unknown[];
        }[] =>
          (path?.instructions ?? []).map((pi) => ({
            action: pi.action,
            data: pi.data.map(formatValue),
          }));
        return {
          action: ins.action,
          color: data.style?.color,
          alpha:
            data.style?.alpha !== undefined
              ? round(data.style.alpha)
              : undefined,
          width:
            data.style?.width !== undefined
              ? round(data.style.width)
              : undefined,
          path: formatPath(data.path),
          ...(data.hole !== undefined && { hole: formatPath(data.hole) }),
        };
      });

    const snapshotLayer = (layer: BoxLayer) => {
      const visible: unknown[] = [];
      for (const child of layer.container.children) {
        if (!child.visible) continue;
        if (child instanceof Graphics) {
          visible.push({
            kind: "graphics",
            zIndex: child.zIndex,
            instructions: describeSheet(child),
          });
        } else if (child instanceof Sprite) {
          const b = child.bounds;
          const fr = child.texture.frame;
          const uvs = child.texture.uvs;
          visible.push({
            kind: "sprite",
            zIndex: child.zIndex,
            x: round(child.position.x),
            y: round(child.position.y),
            sx: round(child.scale.x),
            sy: round(child.scale.y),
            bounds: [
              round(b.minX),
              round(b.minY),
              round(b.maxX),
              round(b.maxY),
            ],
            frame: [
              round(fr.x),
              round(fr.y),
              round(fr.width),
              round(fr.height),
            ],
            uvs: [round(uvs.x0), round(uvs.y0), round(uvs.x2), round(uvs.y2)],
            texture: describeTextureSource(child.texture.source),
            alpha: round(child.alpha),
            blendMode: child.blendMode,
          });
        } else if (
          child instanceof Mesh &&
          child.geometry instanceof MeshGeometry
        ) {
          const pos = Array.from(child.geometry.positions, round);
          const uvs = Array.from(child.geometry.uvs, round);
          visible.push({
            kind: "mesh",
            zIndex: child.zIndex,
            x: round(child.position.x),
            y: round(child.position.y),
            sx: round(child.scale.x),
            sy: round(child.scale.y),
            texture: describeTextureSource(child.texture.source),
            alpha: round(child.alpha),
            blendMode: child.blendMode,
            positions: pos,
            uvs,
          });
        }
      }
      return visible;
    };

    const layouts = [
      {
        scene: { x: -400, y: -250, width: 1280, height: 720 },
        opening: { x: 0, y: 0, width: 480, height: 291 },
        cw: 96,
        ch: 97,
      },
      {
        scene: { x: -120, y: -260, width: 390, height: 844 },
        opening: { x: 10, y: 20, width: 320, height: 195 },
        cw: 64,
        ch: 65,
      },
      {
        scene: { x: -200, y: -150, width: 640, height: 360 },
        opening: { x: 0, y: 0, width: 250, height: 150 },
        cw: 50,
        ch: 50,
      },
    ] as const;

    const allCells: readonly [number, number][] = Array.from(
      { length: 5 },
      (_, r) => [0, 1, 2].map((c): [number, number] => [r, c]),
    ).flat();

    const makeStepShapes = (step: number, forGlow: boolean): Shape[] => {
      // Explicit deterministic edge-case transitions at early steps:
      // Step 0-2: corners sheen outside -> inside -> empty (catches A1 pool hole)
      // Step 3-5: clipped glow at top edge -> center -> wholly outside -> bottom-right edge (catches A2 stale bounds & A1 clipped-sprite hole)
      // Step 6-9: settled gilded/corners first (mimics skip at 320 ms) -> empty -> mixed settled + arriving + not-started over reels 0..4 (catches point 1 draw order!)
      const layout = step < 10 ? layouts[0] : pick(layouts);
      const { cw, ch, opening, scene } = layout;
      const scale = Math.min(cw / 96, ch / 97);
      const w0 = cw - 8 * scale;
      const h0 = ch - 8 * scale;
      const r0 = Math.min(14 * scale, 0.14 * w0);

      if (forGlow) {
        if (
          step === 2 ||
          step === 7 ||
          step === 10 ||
          (step > 10 && rand() < 0.14)
        )
          return [];
        const chosen: readonly [number, number][] =
          step === 3
            ? [[0, 0]]
            : step === 4
              ? [[2, 1]]
              : step === 5
                ? [
                    [-2, -2],
                    [4, 2],
                  ]
                : allCells.filter(() => rand() < 0.35);
        const s = 1 + 0.07 * rand();
        const R = 0.66 * Math.max(w0, h0);
        const pad = 2;
        return chosen.map(([reel, row]) => ({
          shape: "stamp" as const,
          key: `glow:${w0.toFixed(2)}x${h0.toFixed(2)}:#ffe9b0`,
          bounds: {
            x: -R - pad,
            y: -R - pad,
            width: 2 * (R + pad),
            height: 2 * (R + pad),
          },
          x: opening.x + reel * cw + cw / 2,
          y: opening.y + row * ch + ch / 2,
          scaleX: s,
          scaleY: s,
          opacity: 0.1 + 0.3 * rand(),
          blend: "add" as const,
          clip: opening,
          shapes: [
            {
              shape: "ellipse" as const,
              x: -R,
              y: -R,
              width: 2 * R,
              height: 2 * R,
              fill: "#ffe9b0",
            },
          ],
        }));
      }

      if (
        step === 2 ||
        step === 7 ||
        step === 10 ||
        (step > 10 && rand() < 0.14)
      )
        return [];

      const kind: "gilded" | "corners" | "plain" =
        step < 2 || step === 9
          ? "corners"
          : step === 6 || step === 8
            ? "gilded"
            : pick(["gilded", "corners", "plain"] as const);
      const count =
        step < 2 ? 3 : step >= 6 && step <= 9 ? 5 : Math.floor(rand() * 16);
      const chosen =
        step < 2
          ? ([
              [0, 0],
              [2, 1],
              [4, 2],
            ] as const)
          : step >= 6 && step <= 9
            ? ([
                [0, 1],
                [1, 1],
                [2, 1],
                [3, 1],
                [4, 1],
              ] as const)
            : allCells.slice(0, count);
      const shapes: Shape[] = [];
      const color = step % 17 === 0 ? "#ffd34d" : "#ffe9b0";

      // Dark sheet with rect or polygon opening
      const firstCell = chosen[0];
      if (firstCell && (step === 8 || step === 9 || rand() < 0.7)) {
        const usePoly = rand() < 0.5;
        shapes.push({
          shape: "rectangle",
          ...scene,
          fill: "#000000",
          opacity: 0.22 + 0.24 * rand(),
          openings: usePoly
            ? [
                {
                  shape: "polygon",
                  points: [
                    { x: opening.x + firstCell[0] * cw, y: opening.y },
                    { x: opening.x + (firstCell[0] + 1) * cw, y: opening.y },
                    {
                      x: opening.x + (firstCell[0] + 1) * cw,
                      y: opening.y + ch,
                    },
                    { x: opening.x + firstCell[0] * cw, y: opening.y + ch },
                  ],
                },
              ]
            : chosen.map(([reel, row]) => ({
                shape: "rectangle" as const,
                x: opening.x + reel * cw,
                y: opening.y + row * ch,
                width: cw,
                height: ch,
                corner: 4 * scale,
              })),
        });
      }

      const mode =
        step === 0
          ? "hold-sheen-outside"
          : step === 1 || step === 6
            ? "hold-sheen-inside"
            : step === 8 || step === 9
              ? "staggered"
              : pick(["staggered", "hold", "leaving"] as const);
      // Staggered arrival time across reels: mixes settled sprites, arriving meshes, and not-yet-started cells!
      const staggeredNow = step === 8 || step === 9 ? 540 : 120 + rand() * 750;
      const al = 0.2 + 0.8 * rand();
      const pad = Math.ceil(11 * scale);

      for (const [reel, row] of chosen) {
        const cx = opening.x + reel * cw + cw / 2;
        const cy = opening.y + row * ch + ch / 2;
        if (kind === "plain") {
          const lw = Math.min(cw, ch) * 0.05;
          shapes.push({
            shape: "rectangle",
            x: opening.x + reel * cw + lw,
            y: opening.y + row * ch + lw,
            width: cw - 2 * lw,
            height: ch - 2 * lw,
            corner: 2 * lw,
            line: "#ffd34d",
            lineWidth: lw,
            opacity: al,
          });
          continue;
        }
        // Per-reel arrival progress when staggered: reel 0 settled, reels 1-3 arriving, reel 4 not started (or mixed)
        let on = 1;
        let s = mode === "leaving" ? 1 + 0.05 * rand() : 1;
        if (mode === "staggered") {
          const startedAt = reel * 110;
          if (staggeredNow <= startedAt) continue; // not yet started!
          const u = Math.min(1, (staggeredNow - startedAt) / 560);
          const a = 1 - Math.pow(1 - u, 3);
          s = 1 + 0.07 * (1 - a);
          on = Math.min(1, 1.15 * a);
        }
        if (kind === "gilded") {
          shapes.push({
            shape: "stamp",
            key: `gilded:${w0.toFixed(2)}x${h0.toFixed(2)}:${color}`,
            bounds: {
              x: -w0 / 2 - pad,
              y: -h0 / 2 - pad,
              width: w0 + 2 * pad,
              height: h0 + 2 * pad,
            },
            x: cx,
            y: cy,
            scaleX: s,
            scaleY: s,
            opacity: al,
            shapes: [
              {
                shape: "rectangle",
                x: -w0 / 2,
                y: -h0 / 2,
                width: w0,
                height: h0,
                corner: r0,
                line: color,
                lineWidth: 6 * scale,
              },
            ],
            ...(on < 1
              ? {
                  reveal: {
                    width: w0,
                    height: h0,
                    corner: r0,
                    inset: 12 * scale,
                    progress: on,
                  },
                }
              : {}),
          });
          if (on >= 1) {
            const bw = w0 * s;
            const bh = h0 * s;
            const br = r0 * s;
            const per = roundedRectPerimeter(bw, bh, br);
            shapes.push({
              shape: "rectangle",
              x: cx - bw / 2,
              y: cy - bh / 2,
              width: bw,
              height: bh,
              corner: br,
              line: "#ffffff",
              lineWidth: 3.2 * scale * s,
              lineCap: "round",
              dash: [0.13 * per, 0.87 * per],
              dashOffset: -per * rand(),
              opacity: 0.95 * al,
              blend: "add",
              shadow: {
                color,
                opacity: al,
                blur: 12 * scale * s,
              },
            });
          }
          continue;
        }
        // corners
        const fullArm = Math.max(r0 + scale, 0.27 * Math.min(w0, h0));
        const arm = on < 1 ? Math.max(r0 + scale, fullArm * on) : fullArm;
        const cornerExtent = Math.ceil(pad + fullArm + 9.5 * scale);
        for (const region of [
          {
            tag: "tl" as const,
            ox: -w0 / 2,
            oy: -h0 / 2,
            bounds: {
              x: -w0 / 2 - pad,
              y: -h0 / 2 - pad,
              width: cornerExtent,
              height: cornerExtent,
            },
          },
          {
            tag: "br" as const,
            ox: w0 / 2,
            oy: h0 / 2,
            bounds: {
              x: w0 / 2 + pad - cornerExtent,
              y: h0 / 2 + pad - cornerExtent,
              width: cornerExtent,
              height: cornerExtent,
            },
          },
        ]) {
          shapes.push({
            shape: "stamp",
            key: `corners-${region.tag}:${w0.toFixed(2)}x${h0.toFixed(2)}:${color}`,
            bounds: region.bounds,
            x: cx,
            y: cy,
            scaleX: s,
            scaleY: s,
            opacity: al,
            shapes: [
              {
                shape: "corners",
                x: -w0 / 2,
                y: -h0 / 2,
                width: w0,
                height: h0,
                corner: r0,
                arm: fullArm,
                line: color,
                lineWidth: 7 * scale,
              },
            ],
            ...(arm < fullArm
              ? {
                  reveal: {
                    kind: "corner" as const,
                    corner: region.tag,
                    originX: region.ox,
                    originY: region.oy,
                    radius: r0,
                    arm,
                    fullArm,
                  },
                }
              : {}),
          });
        }
        if (arm >= fullArm) {
          const bw = w0 * s;
          const bh = h0 * s;
          const bx = cx - bw / 2;
          const by = cy - bh / 2;
          // At step 0, reel 0 sheen is outside while reel 2 sheen is inside (triggers A1 pool hole!).
          const travel =
            mode === "hold-sheen-outside"
              ? reel === 0
                ? -0.6
                : 0.5
              : mode === "hold-sheen-inside"
                ? 0.45
                : -0.6 + 2.2 * rand();
          const sx0 = bx + travel * bw - 0.25 * bw;
          const sx1 = bx + travel * bw + 0.25 * bw;
          shapes.push({
            shape: "rectangle",
            x: bx + scale,
            y: by + scale,
            width: Math.max(0, bw - 2 * scale),
            height: Math.max(0, bh - 2 * scale),
            corner: Math.max(0, r0 * s - scale),
            fill: {
              kind: "linear",
              x0: sx0,
              y0: by,
              x1: sx1,
              y1: by + 0.28 * bh,
              stops: [
                { offset: 0, color: "#ffffff", opacity: 0 },
                { offset: 0.5, color: "#ffffff", opacity: 0.34 * al },
                { offset: 1, color: "#ffffff", opacity: 0 },
              ],
            },
            opacity: 1,
            blend: "add",
          });
        }
      }
      return shapes;
    };

    for (const forGlow of [false, true]) {
      const usedLayer = new BoxLayer(drawSimpleOntoGraphics);
      try {
        for (let step = 0; step < 150; step++) {
          const shapes = makeStepShapes(step, forGlow);
          usedLayer.draw(shapes);

          const freshLayer = new BoxLayer(drawSimpleOntoGraphics);
          try {
            freshLayer.draw(shapes);
            expect(
              snapshotLayer(usedLayer),
              `${forGlow ? "glow" : "boxes"} step ${step}`,
            ).toEqual(snapshotLayer(freshLayer));
          } finally {
            freshLayer.destroy();
          }
        }
      } finally {
        usedLayer.destroy();
      }
    }
  });

  it("never sorts children during a 1.3 s corners hold while sheens appear and disappear", () => {
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      ellipse: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      createLinearGradient: () => ({ addColorStop: vi.fn() }),
      createRadialGradient: () => ({ addColorStop: vi.fn() }),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
      globalAlpha: 1,
      globalCompositeOperation: "source-over",
      shadowColor: "",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
    };
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ctx,
      }),
    });
    const layer = new BoxLayer((g, s) => {
      if (s.shape === "rectangle" && typeof s.fill === "string") {
        g.rect(s.x, s.y, s.width, s.height).fill({
          color: s.fill,
          alpha: s.opacity ?? 1,
        });
      }
    });
    const buildHoldShapes = (nowMs: number): Shape[] => {
      const shapes: Shape[] = [
        {
          shape: "rectangle",
          x: 0,
          y: 0,
          width: 600,
          height: 400,
          fill: "#000000",
          opacity: 0.4,
        },
      ];
      for (const reel of [0, 1, 2]) {
        const cx = 100 + reel * 120;
        const cy = 200;
        for (const tag of ["tl", "tr", "bl", "br"] as const) {
          shapes.push({
            shape: "stamp",
            key: `corners-${tag}:100.00x100.00:#ffd700`,
            bounds: { x: -60, y: -60, width: 45, height: 45 },
            x: cx,
            y: cy,
            shapes: [
              {
                shape: "corners",
                x: -50,
                y: -50,
                width: 100,
                height: 100,
                corner: 10,
                arm: 25,
                line: "#ffd700",
                lineWidth: 6,
              },
            ],
          });
        }
        // Sheen sweeps in and out on each reel with staggered phase across 1.3 s.
        const phase = (nowMs + reel * 140) % 700;
        if (phase < 320) {
          const u = phase / 320;
          const x0 = cx - 50 + (-0.6 + 2.2 * u) * 100;
          shapes.push({
            shape: "rectangle",
            x: cx - 49,
            y: cy - 49,
            width: 98,
            height: 98,
            corner: 9,
            blend: "add",
            fill: {
              kind: "linear",
              x0,
              y0: cy - 50,
              x1: x0 + 50,
              y1: cy - 22,
              stops: [
                { offset: 0, color: "#ffffff", opacity: 0 },
                { offset: 0.5, color: "#ffffff", opacity: 0.34 },
                { offset: 1, color: "#ffffff", opacity: 0 },
              ],
            },
          });
        }
      }
      return shapes;
    };

    try {
      // Warm up initial pool slots for all 3 boxes and their 3 sheens (at t=0, phases 0/140/280 are all < 320).
      layer.draw(buildHoldShapes(0));
      let sorts = 0;
      const origSort = layer.container.sortChildren.bind(layer.container);
      layer.container.sortChildren = () => {
        sorts += 1;
        origSort();
      };
      for (let t = 16; t <= 1316; t += 16) {
        layer.draw(buildHoldShapes(t));
      }
      expect(sorts).toBe(0);
    } finally {
      layer.destroy();
    }
  });

  it("collapses floating-point noise in stamp bounds to one cached texture and prepares textures without showing them", () => {
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
      globalAlpha: 1,
      globalCompositeOperation: "source-over",
      shadowColor: "",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
    };
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ctx,
      }),
    });
    const layer = new BoxLayer(() => {});
    try {
      const makeStamp = (eps: number): Extract<Shape, { shape: "stamp" }> => ({
        shape: "stamp",
        key: "gilded:150.00x150.00:#ffd700",
        bounds: {
          x: -92 + eps,
          y: -92 - eps,
          width: 184 + eps * 2,
          height: 184 - eps * 2,
        },
        x: 200,
        y: 200,
        shapes: [
          {
            shape: "rectangle",
            x: -75,
            y: -75,
            width: 150,
            height: 150,
            line: "#ffd700",
            lineWidth: 6,
          },
        ],
      });
      const prepared = layer.prepare([
        makeStamp(0),
        makeStamp(1e-12),
        makeStamp(-1e-12),
      ]);
      expect(prepared.length).toBe(1);
      expect(layer.textures().length).toBe(1);
      // prepare() leaves the container with zero visible sprites.
      const visibleSprites = layer.container.children.filter(
        (c) => c instanceof Sprite && c.visible,
      );
      expect(visibleSprites.length).toBe(0);
    } finally {
      layer.destroy();
    }
  });

  it("scales running-light ring geometry uniformly without recomputing ring samples per scale step", () => {
    const layer = new BoxLayer(() => {});
    try {
      const makeLight = (
        scale: number,
      ): Extract<Shape, { shape: "rectangle" }> => {
        const w = 100 * scale;
        const h = 120 * scale;
        const r = 12 * scale;
        const per = roundedRectPerimeter(w, h, r);
        return {
          shape: "rectangle",
          x: 50 - w / 2,
          y: 60 - h / 2,
          width: w,
          height: h,
          corner: r,
          line: "#ffffff",
          lineWidth: 3.2 * scale,
          dash: [per * 0.13, per * 0.87],
          dashOffset: -per * 0.2,
          opacity: 0.95,
          blend: "add",
          shadow: { color: "#ffd34d", opacity: 1, blur: 12 * scale },
        };
      };
      const prepared = layer.prepare([makeLight(1)]);
      expect(prepared).toHaveLength(1);
      layer.draw([makeLight(1)]);
      const mesh = layer.container.children.find(
        (c): c is Mesh => c instanceof Mesh,
      )!;
      const basePositions = Array.from(mesh.geometry.positions);
      expect(mesh.scale.x).toBeCloseTo(100, 4);
      expect(mesh.scale.y).toBeCloseTo(100, 4);

      layer.draw([makeLight(1.05)]);
      expect(mesh.scale.x).toBeCloseTo(105, 4);
      expect(mesh.scale.y).toBeCloseTo(105, 4);
      expect(Array.from(mesh.geometry.positions)).toEqual(basePositions);
    } finally {
      layer.destroy();
    }
  });

  it("caps cached plain stamps with LRU eviction across 200 colors/radii without evicting on-screen stamps", () => {
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      globalAlpha: 1,
      globalCompositeOperation: "source-over",
      shadowColor: "",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
    };
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ctx,
      }),
    });

    const layer = new BoxLayer(() => {});
    try {
      const pinned: Shape = {
        shape: "rectangle",
        x: 0,
        y: 0,
        width: 80,
        height: 80,
        corner: 8,
        line: "#ffffff",
        lineWidth: 2,
      };
      for (let i = 0; i < 200; i++) {
        const hex = `#${i.toString(16).padStart(6, "0")}`;
        layer.draw([
          pinned,
          {
            shape: "rectangle",
            x: 100,
            y: 0,
            width: 80,
            height: 80,
            corner: 4 + (i % 12),
            line: hex,
            lineWidth: 2,
          },
        ]);
      }
      // Cache must stay strictly bounded rather than retaining all 200 textures.
      expect(layer.textures().length).toBeLessThanOrEqual(64);
      // Every visible sprite on screen must still point to a live (non-destroyed) texture.
      const visibleSprites = layer.container.children.filter(
        (c): c is Sprite => c instanceof Sprite && c.visible,
      );
      expect(visibleSprites.length).toBe(2);
      for (const sp of visibleSprites) {
        expect(sp.texture.destroyed).toBe(false);
        expect(sp.texture.source.destroyed).toBe(false);
      }
    } finally {
      layer.destroy();
    }
  });

  it("falls back to ordinary drawing without caching when getContext returns null, and recovers once available", () => {
    let returnNull = true;
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      globalAlpha: 1,
      globalCompositeOperation: "source-over",
      shadowColor: "",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
    };
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => (returnNull ? null : ctx),
      }),
    });

    const drawnSimple: Shape[] = [];
    const layer = new BoxLayer((_g, shape) => {
      drawnSimple.push(shape);
    });
    try {
      const box: Shape = {
        shape: "rectangle",
        x: 10,
        y: 10,
        width: 90,
        height: 90,
        corner: 10,
        line: "#ffd34d",
        lineWidth: 3,
      };
      layer.draw([box]);
      // Must NOT cache an empty stamp texture, and MUST draw via ordinary drawSimple fallback.
      expect(layer.textures()).toHaveLength(0);
      expect(drawnSimple).toHaveLength(1);

      // Once 2D context works again, drawing the same box builds and caches the real stamp.
      returnNull = false;
      layer.draw([box]);
      expect(layer.textures()).toHaveLength(1);
    } finally {
      layer.destroy();
    }
  });

  it("falls back to ordinary drawing when a rounded rectangle exceeds the GPU texture limit (4,200 px)", () => {
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      globalAlpha: 1,
      globalCompositeOperation: "source-over",
      shadowColor: "",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
    };
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ctx,
      }),
    });

    const drawnSimple: Shape[] = [];
    const layer = new BoxLayer((_g, shape) => {
      drawnSimple.push(shape);
    });
    try {
      layer.draw([
        {
          shape: "rectangle",
          x: 0,
          y: 0,
          width: 4200,
          height: 120,
          corner: 12,
          line: "#ffd34d",
          lineWidth: 4,
        },
      ]);
      // 4200 * 2 exceeds the stamp texture limit, so it must fall back to ordinary drawSimple.
      expect(layer.textures()).toHaveLength(0);
      expect(drawnSimple).toHaveLength(1);
    } finally {
      layer.destroy();
    }
  });

  it("keeps clipped running-light mesh vertices strictly inside its clip box with transparent outer edge and zero extra textures across scaling", () => {
    const layer = new BoxLayer(() => {});
    try {
      const cell = { x: 100, y: 50, width: 96, height: 97 };
      const cx = cell.x + cell.width / 2;
      const cy = cell.y + cell.height / 2;
      const w0 = 84;
      const h0 = 85;
      const r0 = 11.76;
      const pad = 4.5;
      const clipBox = {
        x: cx - w0 / 2 - pad,
        y: cy - h0 / 2 - pad,
        width: w0 + 2 * pad,
        height: h0 + 2 * pad,
      };
      const makeLight = (s: number, phase: number): Shape => {
        const bw = w0 * s;
        const bh = h0 * s;
        const br = r0 * s;
        const per = roundedRectPerimeter(bw, bh, br);
        return {
          shape: "rectangle",
          x: cx - bw / 2,
          y: cy - bh / 2,
          width: bw,
          height: bh,
          corner: br,
          line: "#ffffff",
          lineWidth: 3.2 * s,
          dash: [0.13 * per, 0.87 * per],
          dashOffset: -per * phase,
          opacity: 0.95,
          blend: "add",
          shadow: { color: "#ffc64a", opacity: 1, blur: 12 * s },
          clip: {
            x: cx - (w0 / 2 + pad) * s,
            y: cy - (h0 / 2 + pad) * s,
            width: (w0 + 2 * pad) * s,
            height: (h0 + 2 * pad) * s,
          },
        };
      };

      layer.prepare([makeLight(1, 0)]);
      const preparedCount = layer.textures().length;
      expect(preparedCount).toBe(1);

      for (const s of [0.93, 0.96, 0.99, 1]) {
        for (const phase of [0, 0.17, 0.42, 0.73, 0.95]) {
          layer.draw([makeLight(s, phase)]);
          const mesh = layer.container.children.find(
            (c): c is Mesh => c instanceof Mesh && c.visible,
          );
          expect(mesh).toBeDefined();
          const pos = mesh!.geometry.positions;
          for (let i = 0; i < pos.length; i += 2) {
            const wx = mesh!.position.x + pos[i]! * mesh!.scale.x;
            const wy = mesh!.position.y + pos[i + 1]! * mesh!.scale.y;
            expect(wx).toBeGreaterThanOrEqual(clipBox.x - 1e-3);
            expect(wx).toBeLessThanOrEqual(clipBox.x + clipBox.width + 1e-3);
            expect(wy).toBeGreaterThanOrEqual(clipBox.y - 1e-3);
            expect(wy).toBeLessThanOrEqual(clipBox.y + clipBox.height + 1e-3);
          }
          // Outermost row of light texture (v = 1) must be strictly zero so outer edge never hard-clips.
          const tex = mesh!.texture;
          const res = tex.source.resource as Uint8Array;
          const rowStart =
            (tex.source.pixelHeight - 1) * tex.source.pixelWidth * 4;
          for (let i = rowStart; i < res.length; i++) {
            expect(res[i]).toBe(0);
          }
        }
      }
      // Uniform arrival scaling must hit the single prebuilt light texture with zero new allocations.
      expect(layer.textures().length).toBe(preparedCount);
    } finally {
      layer.destroy();
    }
  });

  it("keeps more than eight running-light and sheen textures alive in one draw call and detaches then destroys unused ones later", () => {
    const layer = new BoxLayer(() => {});
    try {
      const makeLight = (i: number): Shape => {
        const w = 2 + i * 0.25;
        const h = 2;
        const r = 0.2;
        const per = roundedRectPerimeter(w, h, r);
        const hex = `#${(0xffd000 + i * 17).toString(16).padStart(6, "0")}`;
        return {
          shape: "rectangle",
          x: i * 10,
          y: 0,
          width: w,
          height: h,
          corner: r,
          line: hex,
          lineWidth: 1 + i * 0.1,
          dash: [per * 0.2, per * 0.8],
          dashOffset: -per * 0.1,
          opacity: 0.9,
          blend: "add",
          shadow: { color: "#ffd34d", opacity: 1, blur: 2 + i * 0.2 },
        };
      };

      const tenLights = Array.from({ length: 10 }, (_, i) => makeLight(i));
      layer.draw(tenLights);
      const visibleLightMeshes = layer.container.children.filter(
        (c): c is Mesh => c instanceof Mesh && c.visible,
      );
      expect(visibleLightMeshes).toHaveLength(10);
      const firstBatchTextures = visibleLightMeshes.map((m) => m.texture);
      for (const [i, mesh] of visibleLightMeshes.entries()) {
        expect(
          mesh.texture.destroyed,
          `running light mesh ${i} must not have its texture destroyed during the same draw()`,
        ).toBe(false);
        expect(
          mesh.texture.source,
          `running light mesh ${i} must keep a live texture source`,
        ).not.toBeNull();
        expect(mesh.texture.source.destroyed).toBe(false);
      }
      expect(layer.textures().length).toBe(10);

      // In a later draw using only one light, excess unused textures above cap 8 are evicted,
      // detached from hidden meshes, and destroyed.
      layer.draw([tenLights[9]!]);
      expect(layer.textures().length).toBeLessThanOrEqual(8);
      expect(firstBatchTextures[0]!.destroyed).toBe(true);
      expect(firstBatchTextures[1]!.destroyed).toBe(true);
      for (const child of layer.container.children) {
        if (child instanceof Mesh) {
          expect(
            child.texture.destroyed,
            "no mesh (visible or hidden) may retain a destroyed light texture",
          ).toBe(false);
        }
      }

      // Repeated frames with new lights stay bounded (no growing store).
      for (let i = 10; i < 30; i++) {
        layer.draw([makeLight(i)]);
      }
      expect(layer.textures().length).toBeLessThanOrEqual(8);

      // Same guarantee for more than eight distinct linear sheens in a single draw call.
      const makeSheen = (i: number): Shape => ({
        shape: "rectangle",
        x: i * 20,
        y: 20,
        width: 40,
        height: 40,
        corner: 4,
        opacity: 0.8,
        blend: "add",
        fill: {
          kind: "linear",
          x0: i * 20,
          y0: 20,
          x1: i * 20 + 40,
          y1: 60,
          stops: [
            { offset: 0, color: "#ffffff", opacity: 0 },
            {
              offset: 0.25 + i * 0.04,
              color: `#${(0xfff000 + i * 11).toString(16).padStart(6, "0")}`,
              opacity: 1,
            },
            { offset: 1, color: "#ffffff", opacity: 0 },
          ],
        },
      });
      const tenSheens = Array.from({ length: 10 }, (_, i) => makeSheen(i));
      layer.draw(tenSheens);
      const visibleSheenMeshes = layer.container.children.filter(
        (c): c is Mesh => c instanceof Mesh && c.visible,
      );
      expect(visibleSheenMeshes).toHaveLength(10);
      const firstSheenTextures = visibleSheenMeshes.map((m) => m.texture);
      for (const [i, mesh] of visibleSheenMeshes.entries()) {
        expect(
          mesh.texture.destroyed,
          `sheen mesh ${i} must not have its texture destroyed during the same draw()`,
        ).toBe(false);
        expect(mesh.texture.source).not.toBeNull();
        expect(mesh.texture.source.destroyed).toBe(false);
      }

      layer.draw([tenSheens[9]!]);
      expect(firstSheenTextures[0]!.destroyed).toBe(true);
      expect(firstSheenTextures[1]!.destroyed).toBe(true);
      for (const child of layer.container.children) {
        if (child instanceof Mesh) {
          expect(
            child.texture.destroyed,
            "no mesh (visible or hidden) may retain a destroyed sheen texture",
          ).toBe(false);
        }
      }
    } finally {
      layer.destroy();
    }
  });

  it("creates zero new light, sheen, or stamp textures during three rounds of 2x2 arriving cells after prepare", () => {
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      createLinearGradient: () => ({ addColorStop: vi.fn() }),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      globalAlpha: 1,
      globalCompositeOperation: "source-over",
      shadowColor: "",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
    };
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ctx,
      }),
    });

    const cells = [
      { x: 0, y: 0, width: 2, height: 2 },
      { x: 2, y: 0, width: 2, height: 2 },
      { x: 4, y: 0, width: 2, height: 2 },
    ] as const;

    const scale = 2 / 96;
    const pad = 4.5 * scale;
    const w0 = 1.75;
    const h0 = 1.75;
    const r0 = 0.245;

    const makeShapesForKind = (
      kind: "plain" | "gilded" | "corners",
      cell: (typeof cells)[number],
      reel: number,
      now: number,
      startedAt: number,
    ): Shape[] => {
      const cx = cell.x + cell.width / 2;
      const cy = cell.y + cell.height / 2;
      if (kind === "plain") {
        const lw = Math.min(cell.width, cell.height) * 0.05;
        return [
          {
            shape: "rectangle",
            x: cell.x + lw,
            y: cell.y + lw,
            width: cell.width - 2 * lw,
            height: cell.height - 2 * lw,
            corner: 2 * lw,
            line: "#ffd34d",
            lineWidth: lw,
            opacity: 1,
          },
        ];
      }
      const raw =
        startedAt === -Infinity
          ? 1
          : Math.min(1, Math.max(0, (now - startedAt) / 560));
      const a = 1 - Math.pow(1 - raw, 3);
      if (a <= 0) return [];
      const s = 1 - 0.07 * (1 - a);
      const on = Math.min(1, 1.65 * a);
      if (kind === "gilded") {
        const shapes: Shape[] = [
          {
            shape: "stamp",
            key: `gilded:${w0.toFixed(2)}x${h0.toFixed(2)}:#ffd34d`,
            bounds: {
              x: -w0 / 2 - pad,
              y: -h0 / 2 - pad,
              width: w0 + 2 * pad,
              height: h0 + 2 * pad,
            },
            x: cx,
            y: cy,
            scaleX: s,
            scaleY: s,
            opacity: a,
            shapes: [
              {
                shape: "rectangle",
                x: -w0 / 2,
                y: -h0 / 2,
                width: w0,
                height: h0,
                corner: r0,
                line: "#ffd34d",
                lineWidth: 2 * scale,
              },
            ],
          },
        ];
        if (on >= 1) {
          const bw = w0 * s;
          const bh = h0 * s;
          const br = r0 * s;
          const bx = cx - bw / 2;
          const by = cy - bh / 2;
          const scaledPad = pad * s;
          const per = roundedRectPerimeter(bw, bh, br);
          const lapShare = (((now / 1500 + 0.19 * reel) % 1) + 1) % 1;
          shapes.push({
            shape: "rectangle",
            x: bx,
            y: by,
            width: bw,
            height: bh,
            corner: br,
            line: "#ffffff",
            lineWidth: 3.2 * scale * s,
            lineCap: "round",
            dash: [0.13 * per, 0.87 * per],
            dashOffset: -per * lapShare,
            opacity: 0.95 * a,
            blend: "add",
            shadow: {
              color: "#ffd34d",
              opacity: a,
              blur: 12 * scale * s,
            },
            clip: {
              x: bx - scaledPad,
              y: by - scaledPad,
              width: bw + 2 * scaledPad,
              height: bh + 2 * scaledPad,
            },
          });
        }
        return shapes;
      }

      // corners + sheen
      const bw = w0 * s;
      const bh = h0 * s;
      const bx = cx - bw / 2;
      const by = cy - bh / 2;
      const clipInset = 2 * scale * s;
      const phase = (((now + 140 * reel) % 1200) + 1200) % 1200;
      const shapes: Shape[] = [
        {
          shape: "stamp",
          key: `corners-tl:${w0.toFixed(2)}x${h0.toFixed(2)}:#ffd34d`,
          bounds: {
            x: -w0 / 2 - pad,
            y: -h0 / 2 - pad,
            width: w0 + 2 * pad,
            height: h0 + 2 * pad,
          },
          x: cx,
          y: cy,
          scaleX: s,
          scaleY: s,
          opacity: a,
          shapes: [
            {
              shape: "rectangle",
              x: -w0 / 2,
              y: -h0 / 2,
              width: w0,
              height: h0,
              corner: r0,
              line: "#ffd34d",
              lineWidth: 2 * scale,
            },
          ],
        },
      ];
      if (phase < 420) {
        const u = phase / 420;
        const left = bx + (-0.3 + 1.6 * u) * bw;
        shapes.push({
          shape: "rectangle",
          x: bx + clipInset,
          y: by + clipInset,
          width: Math.max(0, bw - 2 * clipInset),
          height: Math.max(0, bh - 2 * clipInset),
          corner: Math.max(0, r0 * s - clipInset),
          fill: {
            kind: "linear",
            x0: left,
            y0: by,
            x1: left + 0.35 * bw,
            y1: by + 0.35 * bh,
            stops: [
              { offset: 0, color: "#ffffff", opacity: 0 },
              { offset: 0.5, color: "#ffffff", opacity: 0.55 },
              { offset: 1, color: "#ffffff", opacity: 0 },
            ],
          },
          opacity: a,
          blend: "add",
        });
      }
      return shapes;
    };

    for (const kind of ["plain", "gilded", "corners"] as const) {
      const layer = new BoxLayer(() => {});
      try {
        const prepared = layer.prepare(
          makeShapesForKind(kind, cells[0], 0, 100, -Infinity),
        );
        const known = new Set(prepared);
        let newTextures = 0;
        for (let round = 1; round <= 3; round++) {
          for (let now = 0; now <= 900; now += 16) {
            const frameShapes = cells.flatMap((cell, reel) =>
              makeShapesForKind(kind, cell, reel, now, reel * 110),
            );
            layer.draw(frameShapes);
            for (const tex of layer.textures()) {
              if (!known.has(tex)) {
                known.add(tex);
                newTextures += 1;
              }
            }
          }
          layer.draw([]);
        }
        expect(
          newTextures,
          `${kind}: 3 rounds of 2x2 arriving cells must create 0 new textures after prepare`,
        ).toBe(0);
      } finally {
        layer.destroy();
      }
    }
  });
});
