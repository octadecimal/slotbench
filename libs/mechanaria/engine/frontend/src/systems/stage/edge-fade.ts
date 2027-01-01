// The soft edge at the top and the bottom of a reel. A picture that reaches into it is
// drawn by a mesh whose shader lowers the opacity by height, without a mask or a
// surface. A clip's meshes take the same shader, so both fade alike.
import type { ReelFrame } from "mechanaria-engine-core/systems/frontend/stage";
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

/** How the edges lie for the picture that a slot shows at one moment. */
export interface EdgeLine {
  /** Whether the picture is of the reel's own rows: those it left, or lands on. */
  own: boolean;
  /** Neither faded nor cut: an own row in the pull-back or the bounce. */
  whole: boolean;
  /** How deep the zone is, in rows. */
  depth: number;
  /** How far, in rows, an own row's picture is from where it stands at rest. */
  moved: number;
}

/**
 * The line for `slot` of a reel of `rows` rows whose soft edge is at most `zone` deep.
 * Without a frame, or once it settled, the reel stands. The zone is never deeper than
 * the way since the start or to the landing, so it needs no time of its own.
 */
export function edgeLine(
  frame: ReelFrame | undefined,
  slot: number,
  rows: number,
  zone: number,
  into: EdgeLine = { own: false, whole: false, depth: 0, moved: 0 },
): EdgeLine {
  const rolling = frame !== undefined && !frame.settled;
  const distance = rolling ? frame.distance : 0;
  const landsAt = rolling ? frame.landsAt : undefined;
  const left = landsAt === undefined ? Infinity : landsAt - distance;
  const landed = rolling && frame.landed === true;
  const fromStart = !landed && Math.abs(distance) <= Math.abs(left);
  // Where this picture stood at the start, or will stand after the landing.
  const row =
    slot - Math.floor(distance) + (fromStart ? 0 : (landsAt as number));
  const own = row >= 0 && row < rows;
  into.own = own;
  into.whole = own && (landed || distance < 0);
  into.depth = rolling
    ? Math.min(zone, fromStart ? Math.abs(distance) : Math.abs(left))
    : 0;
  into.moved = fromStart ? distance : -left;
  return into;
}

/** A mesh with a shader of its own. */
type FadedMesh = Mesh<MeshGeometry, Shader>;

const isMesh = (node: Container): node is FadedMesh => node instanceof Mesh;

/** For an own row's picture: how it lies to where it stands at rest. */
export interface AtRest {
  /** How far it is below that place, in the coordinates of the cut. */
  moved: number;
  /** How much of what hangs over an edge there still stays: 1 at rest, 0 later. */
  keep: number;
}

export interface EdgeCut {
  /**
   * Draws the sprite between `top` and `bottom` only, fading over `depth` at each. All
   * three are in the coordinates of the sprite's parent. Call it after the sprite was
   * placed: a sprite that reaches into a zone is hidden, and drawn by its mesh. With
   * `rest` the edges lie further out by what the picture hangs over them at rest.
   */
  cut(top: number, bottom: number, depth: number, rest?: AtRest): void;
  /** Hides the mesh. The sprite's own picture is for the caller to restore. */
  whole(): void;
  destroy(): void;
}

/** Makes the mesh for `sprite`, once, directly behind it in its parent. */
export function createEdgeCut(
  sprite: Sprite,
  fadedPicture: (texture: Texture) => FadedPicture = createFadedPicture,
): EdgeCut {
  const parent = sprite.parent!;
  const { mesh: drawn, shade } = fadedPicture(sprite.texture);
  drawn.visible = false;
  parent.addChildAt(drawn, parent.getChildIndex(sprite) + 1);
  /** The sprite's rectangle now, in its own coordinates. */
  const box = new Float32Array(4);
  return {
    cut(top, bottom, depth, rest) {
      drawn.visible = false;
      if (!sprite.visible) return;
      const { minX, maxX, minY, maxY } = sprite.visualBounds;
      sprite.updateLocalTransform();
      const { d, ty } = sprite.localTransform;
      const starts = ty + d * minY;
      const ends = ty + d * maxY;
      if (rest) {
        top -= Math.max(0, top - (starts - rest.moved)) * rest.keep;
        bottom += Math.max(0, ends - rest.moved - bottom) * rest.keep;
      }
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
      shade.set(parent, top, bottom, depth);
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

/**
 * Where the height `y` of `node` lies in its render group, without a new object. The
 * shader measures there too: a filter draws to a surface of its own and moves the
 * group's place on the screen, not what is in it.
 */
export function heightInGroup(node: Container, y: number) {
  let x = 0;
  for (
    let at: Container | null = node;
    at && !at.isRenderGroup;
    at = at.parent
  ) {
    at.updateLocalTransform();
    const { a, b, c, d, tx, ty } = at.localTransform;
    const across = a * x + c * y + tx;
    y = b * x + d * y + ty;
    x = across;
  }
  return y;
}

let program: ReturnType<typeof fadedMesh> | undefined;

/** Pixi's own shader of a mesh, with the opacity lowered by the height in the scene. */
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
        // out: a fragment on a phone may be too coarse for a place in the scene.
        vertex: {
          header: "out vec2 vEdge; uniform vec3 uEdge;",
          end: "float edgeY = (modelMatrix * vec3(position, 1.0)).y; vEdge = vec2(edgeY - uEdge.x, uEdge.y - edgeY) / uEdge.z;",
        },
        fragment: {
          header: "in vec2 vEdge;",
          // The color is premultiplied, so all of it.
          end: "finalColor *= smoothstep(0.0, 1.0, vEdge.x) * smoothstep(0.0, 1.0, vEdge.y);",
        },
      },
    ],
  });

/** The edges that a shader fades at. Its meshes share them. */
export interface EdgeShade {
  /**
   * Where the edges are, and how deep the zone is there, in the coordinates of `node`.
   * With no depth the edges cut in a line.
   */
  set(node: Container, top: number, bottom: number, depth: number): void;
  /** Gives every mesh in `root` that has none the fading shader. */
  apply(root: Container): void;
}

export interface FadedPicture {
  /** A mesh of one rectangle that shows the picture with the fading shader. */
  readonly mesh: FadedMesh;
  readonly shade: Pick<EdgeShade, "set">;
}

function createFadedPicture(texture: Texture): FadedPicture {
  const shade = createEdgeShade();
  const mesh: FadedMesh = new Mesh({
    geometry: new MeshGeometry({
      positions: new Float32Array(8),
      uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    }),
    texture,
  });
  shade.fade(mesh);
  return { mesh, shade };
}

export function createEdgeShade(): EdgeShade & {
  fade(mesh: FadedMesh): void;
} {
  const edge = new Float32Array(3);
  const edges = new UniformGroup({
    uEdge: { value: edge, type: "vec3<f32>" },
  });
  const fade = (node: FadedMesh) => {
    const textureUniforms = new UniformGroup({
      uTextureMatrix: { value: new Matrix(), type: "mat3x3<f32>" },
    });
    const shader = new Shader({
      // Compiled once for all.
      glProgram: (program ??= fadedMesh()),
      resources: {
        uTexture: node.texture.source,
        uSampler: node.texture.source.style,
        textureUniforms,
        edges,
      },
    });
    node.once("destroyed", () => shader.destroy());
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
    set(node, top, bottom, depth) {
      const from = heightInGroup(node, top);
      const to = heightInGroup(node, bottom);
      // The shader divides by the depth.
      const deep = Math.max(0.001, heightInGroup(node, top + depth) - from);
      if (edge[0] === from && edge[1] === to && edge[2] === deep) return;
      edge[0] = from;
      edge[1] = to;
      edge[2] = deep;
      edges.update();
    },
    apply,
    fade,
  };
}
