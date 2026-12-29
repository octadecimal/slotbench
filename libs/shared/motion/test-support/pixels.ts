import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import type { PixelPicture } from "../src/build-silhouette.js";

export function readPng(file: URL): PixelPicture {
  const buf = readFileSync(file);
  let pos = 8;
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    } else if (type === "IDAT") {
      idat.push(data);
    }
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const out = new Uint8Array(width * height * 4);
  const bpp = 4;
  const stride = width * bpp;
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1) + 1);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[y * stride + x - bpp]! : 0;
      const b = y > 0 ? out[(y - 1) * stride + x]! : 0;
      const c = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp]! : 0;
      let p = row[x]!;
      if (filter === 1) p += a;
      else if (filter === 2) p += b;
      else if (filter === 3) p += (a + b) >> 1;
      else if (filter === 4) {
        const pr = a + b - c;
        const pa = Math.abs(pr - a);
        const pb = Math.abs(pr - b);
        const pc = Math.abs(pr - c);
        p += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * stride + x] = p & 0xff;
    }
  }
  return { width, height, data: out };
}

/** Count enclosed transparent holes near `center` surrounded by visible pixels. */
export function maxEnclosedHoleNear(
  picture: PixelPicture,
  center: { x: number; y: number },
  radius: number,
): number {
  const { width, height, data } = picture;
  const solid = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    if (data[i * 4 + 3]! > 24) solid[i] = 1;
  }
  const outside = new Uint8Array(width * height);
  const queue: number[] = [];
  const push = (x: number, y: number) => {
    const idx = y * width + x;
    if (!solid[idx] && !outside[idx]) {
      outside[idx] = 1;
      queue.push(idx);
    }
  };
  for (let x = 0; x < width; x++) {
    push(x, 0);
    push(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    push(0, y);
    push(width - 1, y);
  }
  for (let k = 0; k < queue.length; k++) {
    const p = queue[k]!;
    const x = p % width;
    const y = (p / width) | 0;
    if (x > 0) push(x - 1, y);
    if (x + 1 < width) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y + 1 < height) push(x, y + 1);
  }
  let largest = 0;
  for (let i = 0; i < width * height; i++) {
    if (solid[i] || outside[i]) continue;
    const hole = [i];
    outside[i] = 1;
    let sumX = 0;
    let sumY = 0;
    for (let k = 0; k < hole.length; k++) {
      const p = hole[k]!;
      const x = p % width;
      const y = (p / width) | 0;
      sumX += x + 0.5;
      sumY += y + 0.5;
      for (const [nx, ny] of [
        [x - 1, y],
        [x + 1, y],
        [x, y - 1],
        [x, y + 1],
      ] as const) {
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const ni = ny * width + nx;
        if (!solid[ni] && !outside[ni]) {
          outside[ni] = 1;
          hole.push(ni);
        }
      }
    }
    const cx = sumX / hole.length;
    const cy = sumY / hole.length;
    if (Math.hypot(cx - center.x, cy - center.y) <= radius) {
      largest = Math.max(largest, hole.length);
    }
  }
  return largest;
}
