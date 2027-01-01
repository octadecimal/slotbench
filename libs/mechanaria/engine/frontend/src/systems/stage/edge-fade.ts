// The soft edge at the top and the bottom of a reel. A picture that reaches into it is
// drawn by a mesh whose shader lowers the opacity by height, without a mask or a
// surface. A clip's meshes take the same shader, so both fade alike.
import {
  Container,
  Matrix,
  Mesh,
  MeshGeometry,
  Shader,
  Sprite,
  Texture,
  UniformGroup,
  compileHighShaderGlProgram,
  localUniformBitGl,
  roundPixelsBitGl,
  textureBitGl,
} from "pixi.js";

/** A mesh with a shader of its own. */
type FadedMesh = Mesh<MeshGeometry, Shader>;

const isMesh = (node: Container): node is FadedMesh => node instanceof Mesh;

export interface EdgeCut {
  /**
   * Draws the sprite between `top` and `bottom` only, fading over `depth` at each. All
   * three are in the coordinates of the sprite's parent. Call it after the sprite was
   * placed: a sprite that reaches into a zone is hidden, and drawn by its mesh. Where
   * the edges fade is the shade's to say.
   */
  cut(top: number, bottom: number, depth: number): void;
  /** Hides the mesh. The sprite's own picture is for the caller to restore. */
  whole(): void;
  destroy(): void;
}

/** Makes the mesh for `sprite`, once, directly behind it in its parent. */
export function createEdgeCut(
  sprite: Sprite,
  shade: Pick<EdgeShade, "picture">,
): EdgeCut {
  const parent = sprite.parent!;
  const drawn = shade.picture(sprite.texture);
  drawn.visible = false;
  parent.addChildAt(drawn, parent.getChildIndex(sprite) + 1);
  /** The sprite's rectangle now, in its own coordinates. */
  const box = new Float32Array(4);
  return {
    cut(top, bottom, depth) {
      drawn.visible = false;
      if (!sprite.visible) return;
      const { minX, maxX, minY, maxY } = sprite.visualBounds;
      sprite.updateLocalTransform();
      const { d, ty } = sprite.localTransform;
      const starts = ty + d * minY;
      const ends = ty + d * maxY;
      if (starts >= top + depth && ends <= bottom - depth) return;
      sprite.visible = false;
      if (ends <= top || starts >= bottom) return;
      if (
        box[0] !== minX ||
        box[1] !== maxX ||
        box[2] !== minY ||
        box[3] !== maxY
      ) {
        box[0] = minX;
        box[1] = maxX;
        box[2] = minY;
        box[3] = maxY;
        const { positions } = drawn.geometry;
        positions[0] = positions[6] = minX;
        positions[2] = positions[4] = maxX;
        positions[1] = positions[3] = minY;
        positions[5] = positions[7] = maxY;
        drawn.geometry.getBuffer("aPosition").update();
      }
      drawn.texture = sprite.texture;
      drawn.tint = sprite.tint;
      drawn.alpha = sprite.alpha;
      drawn.renderable = sprite.renderable;
      drawn.setFromMatrix(sprite.localTransform);
      drawn.visible = true;
    },
    whole() {
      drawn.visible = false;
    },
    destroy() {
      const { geometry } = drawn;
      // The texture and its source belong to the symbol's own picture.
      drawn.destroy();
      geometry.destroy(true);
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
        // How far inside each edge, in depths of the zone. The vertex part works it
        // out: a fragment on a phone may be too coarse for a place on the screen.
        vertex: {
          header: "out vec2 vEdge; uniform vec3 uEdge;",
          end: "float edgeY = (worldTransformMatrix * modelMatrix * vec3(position, 1.0)).y; vEdge = vec2(edgeY - uEdge.x, uEdge.y - edgeY) / uEdge.z;",
        },
        fragment: {
          header: "in vec2 vEdge;",
          // The color is premultiplied, so all of it.
          end: "finalColor *= smoothstep(0.0, 1.0, vEdge.x) * smoothstep(0.0, 1.0, vEdge.y);",
        },
      },
    ],
  });

export interface EdgeShade {
  /** Where the edges are on the screen, and how deep the zone is there. */
  set(top: number, bottom: number, depth: number): void;
  /** A mesh of one rectangle that shows `texture` with the fading shader. */
  picture(texture: Texture): FadedMesh;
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
  const shaders = new Set<Shader>();
  const fade = (node: FadedMesh) => {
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
    shaders.add(shader);
    node.once("destroyed", () => {
      shaders.delete(shader);
      shader.destroy();
    });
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
  const apply = (node: Container) => {
    for (const child of node.children) apply(child);
    if (isMesh(node) && !node.shader) fade(node);
  };
  return {
    set(top, bottom, depth) {
      if (edge[0] === top && edge[1] === bottom && edge[2] === depth) return;
      edge[0] = top;
      edge[1] = bottom;
      edge[2] = depth;
      edges.update();
    },
    picture(texture) {
      const mesh: FadedMesh = new Mesh({
        geometry: new MeshGeometry({
          positions: new Float32Array(8),
          uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
          indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
        }),
        texture,
      });
      fade(mesh);
      return mesh;
    },
    apply,
    destroy() {
      for (const shader of shaders) shader.destroy();
      shaders.clear();
    },
  };
}
