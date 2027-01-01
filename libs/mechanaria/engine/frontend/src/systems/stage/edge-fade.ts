// The soft edge at the top and the bottom of a reel. A picture is drawn in parts, ever
// fainter towards the edge, without a mask or a surface. A clip's meshes cannot be cut
// like that: their shader lowers the opacity by height.
import {
  Container,
  Matrix,
  Mesh,
  Rectangle,
  Shader,
  Sprite,
  Texture,
  UniformGroup,
  compileHighShaderGlProgram,
  localUniformBitGl,
  roundPixelsBitGl,
  textureBitGl,
} from "pixi.js";

/** How much shows of what lies `share` of the zone's depth inside an edge. */
export function edgeOpacity(share: number): number {
  const at = Math.min(1, Math.max(0, share));
  return at * at * (3 - 2 * at);
}

export interface EdgeCut {
  /**
   * Draws the sprite between `top` and `bottom` only, fading over `depth` at each. All
   * three are in the coordinates of the sprite's parent. Call it after the sprite was
   * placed: a sprite that has to be cut is hidden, and drawn by its parts.
   */
  cut(top: number, bottom: number, depth: number): void;
  /** Hides the parts. The sprite's own picture is for the caller to restore. */
  whole(): void;
  destroy(): void;
}

/** Makes the parts for `sprite`, once, directly behind it in its parent. */
export function createEdgeCut(sprite: Sprite, steps: number): EdgeCut {
  const parent = sprite.parent!;
  const at = parent.getChildIndex(sprite) + 1;
  // The strips of the top zone, the strips of the bottom zone, and what is between.
  const parts = Array.from({ length: steps * 2 + 1 }, (_, i) => {
    // A frame of its own from the start: without one it would take its source's
    // whole size at every update.
    const texture = new Texture({
      frame: new Rectangle(0, 0, 1, 1),
      orig: new Rectangle(0, 0, 1, 1),
      dynamic: true,
      source: Texture.EMPTY.source,
    });
    const drawn = new Sprite({ texture, visible: false });
    parent.addChildAt(drawn, at + i);
    return { texture, drawn };
  });
  const placed = new Matrix();
  const moved = new Matrix();
  const whole = () => {
    for (const { drawn } of parts) drawn.visible = false;
  };
  return {
    cut(top, bottom, depth) {
      whole();
      if (!sprite.visible) return;
      const base = sprite.texture;
      sprite.updateLocalTransform();
      placed.copyFrom(sprite.localTransform);
      const height = base.frame.height;
      const starts = placed.ty;
      const ends = starts + placed.d * height;
      if (starts >= top + depth && ends <= bottom - depth) return;
      sprite.visible = false;
      /** Shows the picture from `from` to `to`, counted in the parent. */
      const show = (i: number, from: number, to: number, opacity: number) => {
        const first = Math.max(0, (from - starts) / placed.d);
        const last = Math.min(height, (to - starts) / placed.d);
        if (last - first <= 0.01) return;
        const { texture, drawn } = parts[i]!;
        const { x, y, width } = base.frame;
        texture.source = base.source;
        texture.frame.x = x;
        texture.frame.y = y + first;
        texture.frame.width = width;
        texture.frame.height = last - first;
        texture.orig.width = width;
        texture.orig.height = last - first;
        texture.update();
        drawn.texture = texture;
        drawn.tint = sprite.tint;
        drawn.alpha = sprite.alpha * opacity;
        drawn.renderable = sprite.renderable;
        moved.copyFrom(placed);
        moved.tx += placed.c * first;
        moved.ty += placed.d * first;
        drawn.setFromMatrix(moved);
        drawn.visible = true;
      };
      const step = depth / steps;
      for (let i = 0; i < steps; i++) {
        // The outermost strip is all but nothing, and the innermost all but whole.
        const opacity = edgeOpacity(i / (steps - 1));
        show(i, top + step * i, top + step * (i + 1), opacity);
        show(steps + i, bottom - step * (i + 1), bottom - step * i, opacity);
      }
      show(steps * 2, top + depth, bottom - depth, 1);
    },
    whole,
    destroy() {
      for (const { drawn, texture } of parts) {
        drawn.destroy();
        // The source belongs to the symbol's own picture.
        texture.destroy(false);
      }
    },
  };
}

/** Pixi's own shader of a mesh, with the opacity lowered by the height on the screen. */
const fadedMesh = () =>
  compileHighShaderGlProgram({
    name: "edge-faded-mesh",
    bits: [
      localUniformBitGl,
      textureBitGl,
      roundPixelsBitGl,
      {
        name: "edge-fade-bit",
        vertex: {
          header: "out float vEdgeY;",
          end: "vEdgeY = (worldTransformMatrix * modelMatrix * vec3(position, 1.0)).y;",
        },
        fragment: {
          header: "in float vEdgeY; uniform vec3 uEdge;",
          // The same curve as `edgeOpacity`. The color is premultiplied, so all of it.
          end: "finalColor *= smoothstep(0.0, uEdge.z, vEdgeY - uEdge.x) * smoothstep(0.0, uEdge.z, uEdge.y - vEdgeY);",
        },
      },
    ],
  });

export interface EdgeShade {
  /** Where the edges are on the screen, and how deep the zone is there. */
  set(top: number, bottom: number, depth: number): void;
  /** Gives every mesh in `root` that has none the fading shader. */
  apply(root: Container): void;
  destroy(): void;
}

export function createEdgeShade(): EdgeShade {
  let program: ReturnType<typeof fadedMesh> | undefined;
  const edge = new Float32Array(3);
  const edges = new UniformGroup({
    uEdge: { value: edge, type: "vec3<f32>" },
  });
  const shaders: Shader[] = [];
  const apply = (node: Container) => {
    for (const child of node.children) apply(child);
    if (!(node instanceof Mesh) || node.shader) return;
    program ??= fadedMesh();
    const textureUniforms = new UniformGroup({
      uTextureMatrix: { value: new Matrix(), type: "mat3x3<f32>" },
    });
    const shader = new Shader({
      glProgram: program,
      resources: {
        uTexture: node.texture.source,
        uSampler: node.texture.source.style,
        textureUniforms,
        edges,
      },
    });
    shaders.push(shader);
    const follow = () => {
      // A clip may swap a part's picture while it plays.
      const { source, textureMatrix } = node.texture;
      shader.resources["uTexture"] = source;
      shader.resources["uSampler"] = source.style;
      textureUniforms.uniforms.uTextureMatrix = textureMatrix.mapCoord;
    };
    follow();
    node.shader = shader;
    node.onRender = follow;
  };
  return {
    set(top, bottom, depth) {
      if (edge[0] === top && edge[1] === bottom && edge[2] === depth) return;
      edge[0] = top;
      edge[1] = bottom;
      edge[2] = depth;
      edges.update();
    },
    apply,
    destroy() {
      for (const shader of shaders.splice(0)) shader.destroy();
    },
  };
}
