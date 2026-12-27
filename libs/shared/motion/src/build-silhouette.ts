import type { Point, Region } from "@slotbench/scene";

export type PixelPicture = {
  width: number;
  height: number;
  /** Row-major RGBA bytes in variant output pixels, or part-local pixels for a cut. */
  data: Uint8Array | Uint8ClampedArray;
};

export function checkPixels(picture: PixelPicture): void {
  const { width, height, data } = picture;
  if (
    !Number.isSafeInteger(width) ||
    width < 1 ||
    !Number.isSafeInteger(height) ||
    height < 1 ||
    !Number.isSafeInteger(width * height * 4) ||
    !(data instanceof Uint8Array || data instanceof Uint8ClampedArray) ||
    data.length !== width * height * 4
  ) {
    throw new RangeError("Expected a rectangular RGBA picture");
  }
}

export class Silhouette {
  readonly bounds: Region;
  readonly pixels: number[] = [];
  readonly center: Point;
  private readonly counts: Uint32Array;

  constructor(picture: PixelPicture, offset: Point = { x: 0, y: 0 }) {
    const { width, height, data } = picture;
    let left = width,
      right = 0,
      top = height,
      bottom = 0;
    let sumX = 0,
      sumY = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (!data[(y * width + x) * 4 + 3]) continue;
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x + 1);
        bottom = Math.max(bottom, y + 1);
        sumX += x + 0.5;
        sumY += y + 0.5;
        this.pixels.push(y * width + x);
      }
    }
    if (!this.pixels.length)
      throw new RangeError("Picture has no visible pixels");
    const w = right - left;
    const h = bottom - top;
    this.bounds = {
      x: offset.x + left,
      y: offset.y + top,
      width: w,
      height: h,
    };
    this.center = {
      x: offset.x + sumX / this.pixels.length,
      y: offset.y + sumY / this.pixels.length,
    };
    const stride = w + 1;
    this.counts = new Uint32Array(stride * (h + 1));
    for (let i = 0; i < this.pixels.length; i++) {
      const pixel = this.pixels[i]!;
      const x = (pixel % width) - left;
      const y = Math.floor(pixel / width) - top;
      this.pixels[i] = y * w + x;
      this.counts[(y + 1) * stride + x + 1] = 1;
    }
    for (let y = 1; y <= h; y++) {
      let row = 0;
      for (let x = 1; x <= w; x++) {
        const index = y * stride + x;
        row += this.counts[index]!;
        this.counts[index] = row + this.counts[index - stride]!;
      }
    }
  }

  count(left: number, top: number, right: number, bottom: number): number {
    const stride = this.bounds.width + 1;
    return (
      this.counts[bottom * stride + right]! -
      this.counts[bottom * stride + left]! -
      this.counts[top * stride + right]! +
      this.counts[top * stride + left]!
    );
  }

  point(pixel: number): Point {
    const { x, y, width } = this.bounds;
    return {
      x: x + (pixel % width) + 0.5,
      y: y + Math.floor(pixel / width) + 0.5,
    };
  }

  closest(point: Point): number {
    let nearest = this.pixels[0]!;
    let best = Infinity;
    for (const pixel of this.pixels) {
      const { x, y } = this.point(pixel);
      const distance = (x - point.x) ** 2 + (y - point.y) ** 2;
      if (distance < best) {
        nearest = pixel;
        best = distance;
      }
    }
    return nearest;
  }

  farthest(point: Point): Point {
    let tip = this.center;
    let best = -1;
    for (const pixel of this.pixels) {
      const candidate = this.point(pixel);
      const distance =
        (candidate.x - point.x) ** 2 + (candidate.y - point.y) ** 2;
      if (distance > best) {
        tip = candidate;
        best = distance;
      }
    }
    return tip;
  }
}
