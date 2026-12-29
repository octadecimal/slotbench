import type { Matrix } from "@slotbench/scene";
import type { Box } from "mechanaria-engine-core/systems/frontend/stage";

export const identity: Matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

export function multiply(parent: Matrix, local: Matrix): Matrix {
  return {
    a: parent.a * local.a + parent.c * local.b,
    b: parent.b * local.a + parent.d * local.b,
    c: parent.a * local.c + parent.c * local.d,
    d: parent.b * local.c + parent.d * local.d,
    tx: parent.a * local.tx + parent.c * local.ty + parent.tx,
    ty: parent.b * local.tx + parent.d * local.ty + parent.ty,
  };
}

/** The matrix `L` such that `parent * L = child`, subtracting translations first to preserve precision. */
export function relative(parent: Matrix, child: Matrix): Matrix {
  const det = parent.a * parent.d - parent.b * parent.c;
  const dx = child.tx - parent.tx;
  const dy = child.ty - parent.ty;
  return {
    a: (parent.d * child.a - parent.c * child.b) / det,
    b: (parent.a * child.b - parent.b * child.a) / det,
    c: (parent.d * child.c - parent.c * child.d) / det,
    d: (parent.a * child.d - parent.b * child.c) / det,
    tx: (parent.d * dx - parent.c * dy) / det,
    ty: (parent.a * dy - parent.b * dx) / det,
  };
}

/** The smallest upright box around a box that a matrix has turned or scaled. */
export function boxThrough({ a, b, c, d, tx, ty }: Matrix, box: Box): Box {
  const corners = [box.x, box.x + box.width].flatMap((x) =>
    [box.y, box.y + box.height].map((y) => ({
      x: a * x + c * y + tx,
      y: b * x + d * y + ty,
      width: 0,
      height: 0,
    })),
  );
  return around(corners);
}

export function around(boxes: readonly Box[]): Box {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
    height: Math.max(...boxes.map((box) => box.y + box.height)) - y,
  };
}
