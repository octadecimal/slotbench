import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { momentAt } from "./dist/index.js";

import { buildRig } from "./dist/build.js";
import { Silhouette } from "./dist/build-silhouette.js";
import { weightVertices } from "./dist/build-weights.js";

const fixture = (name) =>
  gunzipSync(
    readFileSync(new URL("./src/fixtures/" + name + ".gz", import.meta.url)),
  );
const reference = JSON.parse(fixture("trial-low.json").toString("utf8"));
const side = 96;
const scale = side / 768;
const size = { width: side, height: side };
const region = { x: 0, y: 0, ...size };
const variant = {
  id: "art",
  assetId: "art",
  sourceId: "source",
  crop: { source: size, region, output: size },
  pivot: { x: 0, y: 0 },
};
const target = { kind: "element", id: "subject" };
const screen = side;
const background = [35, 41, 64];
const border = (a, b, x, y) =>
  (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
function sampleTexture(bytes, x, y) {
  x = Math.max(0, Math.min(side - 1, x - 0.5));
  y = Math.max(0, Math.min(side - 1, y - 0.5));
  const x0 = Math.floor(x),
    y0 = Math.floor(y),
    dx = x - x0,
    dy = y - y0;
  const pairs = [
    [x0, y0, (1 - dx) * (1 - dy)],
    [Math.min(side - 1, x0 + 1), y0, dx * (1 - dy)],
    [x0, Math.min(side - 1, y0 + 1), (1 - dx) * dy],
    [Math.min(side - 1, x0 + 1), Math.min(side - 1, y0 + 1), dx * dy],
  ];
  const result = [0, 0, 0, 0];
  for (const [sx, sy, factor] of pairs) {
    const i = (sy * side + sx) * 4,
      alpha = (bytes[i + 3] / 255) * factor;
    result[3] += alpha;
    for (let k = 0; k < 3; k++) result[k] += bytes[i + k] * alpha;
  }
  return result;
}
function frame(rig, meshes, pictures, clip, time) {
  const output = new Float32Array(screen * screen * 3);
  for (let i = 0; i < output.length; i++) output[i] = background[i % 3];
  for (const [partIndex, { vertices, indices }] of meshes.entries()) {
    const hit = new Uint8Array(screen * screen);
    const moved = rig
      ? momentAt(
          {
            schemaVersion: 1,
            clips: [],
            rigs: [
              {
                ...rig,
                parts: rig.parts.map((part, index) => ({
                  ...part,
                  mesh: meshes[index],
                })),
              },
            ],
          },
          clip,
          time,
        )?.parts[partIndex].points.map(([x, y]) => [
          x * 0.72 + side * 0.14,
          y * 0.72 + side * 0.2,
        ])
      : undefined;
    assert(moved);
    for (let i = 0; i < indices.length; i += 3) {
      const [ai, bi, ci] = indices.slice(i, i + 3),
        a = moved[ai],
        b = moved[bi],
        c = moved[ci],
        area = border(a, b, ...c);
      if (Math.abs(area) < 1e-9) continue;
      const [ax, ay] = vertices[ai],
        [bx, by] = vertices[bi],
        [cx, cy] = vertices[ci];
      const xs = [a[0], b[0], c[0]],
        ys = [a[1], b[1], c[1]];
      for (
        let y = Math.max(0, Math.floor(Math.min(...ys)));
        y < Math.min(screen, Math.ceil(Math.max(...ys)));
        y++
      ) {
        for (
          let x = Math.max(0, Math.floor(Math.min(...xs)));
          x < Math.min(screen, Math.ceil(Math.max(...xs)));
          x++
        ) {
          const pixel = y * screen + x;
          if (hit[pixel]) continue;
          const w = border(b, c, x + 0.5, y + 0.5) / area,
            u = border(c, a, x + 0.5, y + 0.5) / area,
            v = 1 - w - u;
          if (Math.min(w, u, v) < -1e-8) continue;
          const rgba = sampleTexture(
            pictures[partIndex],
            w * ax + u * bx + v * cx,
            w * ay + u * by + v * cy,
          );
          for (let k = 0; k < 3; k++)
            output[pixel * 3 + k] =
              rgba[k] + output[pixel * 3 + k] * (1 - rgba[3]);
          hit[pixel] = 1;
        }
      }
    }
  }
  return output;
}
function measure(rig, clips, dense, reduced, pictures) {
  let sum = 0,
    max = 0,
    samples = 0;
  for (const clip of clips)
    for (let phase = 0; phase < 8; phase++) {
      const time = (phase / 8) * clip.length;
      const a = frame(rig, dense, pictures, clip, time);
      const b = frame(rig, reduced, pictures, clip, time);
      for (let i = 0; i < a.length; i += 3) {
        const error =
          (Math.abs(a[i] - b[i]) +
            Math.abs(a[i + 1] - b[i + 1]) +
            Math.abs(a[i + 2] - b[i + 2])) /
          3;
        sum += error;
        max = Math.max(max, error);
      }
      samples++;
    }
  return { mean: sum / (screen * screen * samples), max };
}
function clipsFor(clips, bones) {
  const radians = Math.PI / 180;
  return Object.entries(clips).map(([id, { duration, frames }]) => ({
    kind: "movement",
    id,
    name: id,
    target,
    length: duration * 1000,
    strength: 1,
    hold: 0,
    easing: "even",
    whole: frames.map(({ at, root: [x, y, angle, sx, sy] }) => ({
      at,
      pose: [x * scale, y * scale, angle * radians, sx, sy],
    })),
    bones: bones
      .filter(({ parentId }) => parentId)
      .map(({ id: boneId }) => ({
        boneId,
        keys: frames.map(({ at, angles }) => ({
          at,
          pose: [0, 0, (angles[boneId] ?? 0) * radians, 1, 1],
        })),
      })),
  }));
}

// Match the trial's 16-pixel dense cells and render setup at the fixture scale.
function denseGeometry(image) {
  const coords = [];
  const indices = [];
  const ids = new Map();
  const vertex = (x, y) => {
    const key = y * (side + 1) + x;
    if (!ids.has(key)) {
      ids.set(key, coords.length / 2);
      coords.push(x, y);
    }
    return ids.get(key);
  };
  const step = 16 * scale;
  for (let y = 0; y < side; y += step) {
    for (let x = 0; x < side; x += step) {
      let visible = false;
      for (let row = y; row < y + step; row++) {
        for (let col = x; col < x + step; col++) {
          visible ||= image.data[(row * side + col) * 4 + 3] > 0;
        }
      }
      if (!visible) continue;
      const a = vertex(x, y),
        b = vertex(x + step, y);
      const c = vertex(x, y + step),
        d = vertex(x + step, y + step);
      indices.push(a, b, c, b, d, c);
    }
  }
  return { coords, indices };
}

for (const [subject, publishedMean] of [
  ["fox", 0.0895],
  ["scarab", 0.2509],
]) {
  test(
    "adaptive " + subject + " stays within the trial mesh's deformation error",
    () => {
      const { bones: joints, parts, tips, clips } = reference[subject];
      const bones = joints.map(([id, parentId, x, y]) => ({
        id,
        name: id,
        joint: { x: x * scale, y: y * scale },
        tip: { x: tips[id][0] * scale, y: tips[id][1] * scale },
        ...(parentId && { parentId }),
      }));
      const variantAtRest = { ...variant, pivot: bones[0].joint };
      const images = parts.map(({ name }) => ({
        ...size,
        data: fixture(name + ".rgba"),
      }));
      const cuts =
        subject === "fox"
          ? {
              pictureId: "atlas",
              parts: images.map((picture, i) => ({
                id: "part-" + i,
                picture,
                region,
                boneIds: parts[i].bones,
              })),
            }
          : undefined;
      const { rig } = buildRig({
        target,
        variant: variantAtRest,
        picture: images[0],
        bones,
        cuts,
      });
      const shapes = images.map((image) => new Silhouette(image));
      const bind = ({ coords, indices }, i) => {
        const points = Array.from({ length: coords.length / 2 }, (_, j) => ({
          x: coords[2 * j],
          y: coords[2 * j + 1],
        }));
        const weights = weightVertices(
          shapes[i],
          points,
          bones,
          bones.filter(({ id }) => parts[i].bones.includes(id)),
        );
        return {
          indices,
          vertices: points.map(({ x, y }, j) => [x, y, weights[j]]),
        };
      };
      const dense = images.map((image, i) => bind(denseGeometry(image), i));
      const low = parts.map(({ coords, indices }, i) =>
        bind({ coords: coords.map((value) => value * scale), indices }, i),
      );
      const adaptive = rig.parts.map(({ mesh }) => mesh);
      const movements = clipsFor(clips, bones);
      const pictures = images.map(({ data }) => data);
      const baseline = measure(rig, movements, dense, low, pictures);
      const actual = measure(rig, movements, dense, adaptive, pictures);
      const points = adaptive.map(({ vertices }) => vertices.length);
      const evidence = JSON.stringify({ points, baseline, actual });
      console.log(subject + " mesh comparison " + evidence);
      assert(points.reduce((a, b) => a + b, 0) <= 220, evidence);
      assert(actual.mean <= publishedMean, evidence);
      assert(
        actual.mean <= baseline.mean && actual.max <= baseline.max,
        evidence,
      );
    },
  );
}
