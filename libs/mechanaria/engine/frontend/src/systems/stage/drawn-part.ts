import {
  reelOf,
  removed,
  type Box,
  type DrawingNode,
  type Pose,
  type ReelGrid,
  type Shape,
  type StageElement,
  type StagePart,
  type TextLook,
  type TextNode,
} from "mechanaria-engine-core/systems/frontend/stage";
import { Container, Graphics, Text } from "pixi.js";

interface CanvasPoint {
  readonly x: number;
  readonly y: number;
}

/** The rest box in canvas pixels, starting at its local top left and going clockwise. */
export type CanvasCorners = readonly [
  CanvasPoint,
  CanvasPoint,
  CanvasPoint,
  CanvasPoint,
];

/** Where the scene puts a part, and whom to tell when something about it changes. */
export interface AtRest extends Pose {
  readonly changed: () => void;
}

/** An element or a reel that is drawn by a Pixi container. */
export class DrawnPart implements StagePart {
  readonly container: Container;
  readonly rest: Box;
  readonly visibleAtRest: boolean;
  pose: Pose;
  readonly #atRest: AtRest;
  readonly #attached = new Container();

  constructor(container: Container, rest: Box, atRest: AtRest) {
    this.container = container;
    this.rest = rest;
    this.visibleAtRest = atRest.visible;
    this.#atRest = atRest;
    this.pose = { x: 0, y: 0, opacity: 1, visible: atRest.visible };
    container.addChild(this.#attached);
    this.#apply();
  }

  move(x: number, y: number) {
    this.pose = { ...this.pose, x, y };
    this.#apply();
  }
  fade(opacity: number) {
    this.pose = { ...this.pose, opacity };
    this.#apply();
  }
  show(visible: boolean) {
    this.pose = { ...this.pose, visible };
    this.#apply();
  }
  #apply() {
    const { x, y, opacity, visible } = this.pose;
    this.container.position.set(this.#atRest.x + x, this.#atRest.y + y);
    this.container.alpha = this.#atRest.opacity * opacity;
    this.container.visible = visible;
    this.#atRest.changed();
  }

  attachText({
    size,
    color,
    align = "center",
    within = this.rest,
  }: TextLook): TextNode {
    const { x, y, width, height } = within;
    const side = { left: 0, center: 0.5, right: 1 }[align];
    const text = new Text({
      anchor: { x: side, y: 0.5 },
      x: x + width * side,
      y: y + height / 2,
      // Letters stay sharp on a large window.
      resolution: 2,
      style: {
        fontFamily: "system-ui, sans-serif",
        fontWeight: "bold",
        fontSize: size,
        fill: color,
      },
    });
    return {
      write: (words) => {
        if (text.destroyed) throw removed("text");
        text.text = words;
        text.scale.set(1);
        text.scale.set(Math.min(1, width / text.width, height / text.height));
        this.#atRest.changed();
      },
      remove: this.#attach(text),
    };
  }

  attachDrawing(): DrawingNode {
    const graphics = new Graphics();
    return {
      draw: (shapes) => {
        if (graphics.destroyed) throw removed("drawing");
        graphics.clear();
        for (const shape of shapes) drawShape(graphics, shape);
        this.#atRest.changed();
      },
      remove: this.#attach(graphics),
    };
  }

  /** Returns how to remove it. */
  #attach(node: Text | Graphics) {
    this.#attached.addChild(node);
    return () => {
      node.destroy();
      this.#atRest.changed();
    };
  }

  /** Whether a point of `root` is on its rest box, while it is shown there. */
  isAt(root: Container, x: number, y: number): boolean {
    if (!this.#isShownIn(root)) return false;
    const point = this.container.toLocal({ x, y }, root);
    return (
      point.x >= this.rest.x &&
      point.x < this.rest.x + this.rest.width &&
      point.y >= this.rest.y &&
      point.y < this.rest.y + this.rest.height
    );
  }

  corners(root: Container): CanvasCorners | undefined {
    if (!this.#isShownIn(root)) return undefined;
    const { x, y, width, height } = this.rest;
    const at = (x: number, y: number) => root.toLocal({ x, y }, this.container);
    return [
      at(x, y),
      at(x + width, y),
      at(x + width, y + height),
      at(x, y + height),
    ];
  }

  #isShownIn(root: Container): boolean {
    let above: Container | null = this.container;
    while (above && above !== root) {
      if (!above.visible) return false;
      above = above.parent;
    }
    return above === root;
  }
}

export class DrawnElement extends DrawnPart implements StageElement {
  readonly grid: ReelGrid;
  readonly pickable: boolean;
  readonly #id: string;
  readonly #reels: readonly DrawnPart[];

  constructor(
    id: string,
    container: Container,
    rest: Box,
    atRest: AtRest,
    grid: ReelGrid,
    reels: readonly DrawnPart[],
    pickable: boolean,
  ) {
    super(container, rest, atRest);
    this.#id = id;
    this.grid = grid;
    this.#reels = reels;
    this.pickable = pickable;
  }
  reel(column: number) {
    return reelOf(this.#id, this.#reels, column);
  }
}

function drawShape(graphics: Graphics, shape: Shape) {
  const { fill, line, lineWidth = 1, opacity = 1 } = shape;
  switch (shape.shape) {
    case "rectangle": {
      const { x, y, width, height, corner = 0 } = shape;
      graphics.roundRect(x, y, width, height, corner);
      break;
    }
    case "ellipse": {
      const { x, y, width, height } = shape;
      graphics.ellipse(x + width / 2, y + height / 2, width / 2, height / 2);
      break;
    }
    case "polygon":
      graphics.poly(shape.points.map(({ x, y }) => ({ x, y })));
  }
  if (fill) graphics.fill({ color: fill, alpha: opacity });
  if (line) graphics.stroke({ color: line, width: lineWidth, alpha: opacity });
}
