import {
  contains,
  Id,
  Region,
  VariantRef,
  type Dimensions,
  type Point,
} from "@slotbench/scene";
import { meshShapes } from "./build-mesh.js";
import {
  checkPixels,
  Silhouette,
  type PixelPicture,
} from "./build-silhouette.js";
import { findTips, softJointSampler, weightSampler } from "./build-weights.js";
import { problemMessage, problems, stancePartProblem } from "./problems.js";
import { Rig, RigTarget, boneOrder } from "./rig.js";

export { renderRigRest } from "./build-rest.js";
export type { PixelPicture } from "./build-silhouette.js";

type Bone = Rig["bones"][number];
type Part = Rig["parts"][number];
type Effects<T> = { shadow: T; glow: T };

export type CutPart = {
  id: string;
  /** In the variant's output pixels, or cutting-picture pixels when `stance` is set. */
  region: Region;
  picture: PixelPicture;
  effects?: Effects<PixelPicture>;
  boneIds?: readonly string[];
  /** Blend weights smoothly from parent bone to own bone across the joint. */
  softJoint?: boolean;
  /** Optional named alternate pictures sharing this part's region, packed into the same atlas. */
  pictures?: Readonly<Record<string, PixelPicture>>;
};

export type RigStanceInput = {
  /** Dimensions of the picture made for cutting (regions, joints and mesh are in these pixels). */
  size: Dimensions;
  /** Offset in element output pixels where the cutting picture's (0, 0) sits. */
  offset: Point;
  /** Uniform scale from cutting pixels to element output pixels. */
  scale: number;
  /** Rest turn per bone ID (radians) around each bone's joint in cutting pixels. */
  turns?: Readonly<Record<string, number>>;
};

export type RigPictureInput = {
  /** Variant record in element output pixels (including `pivot`). */
  variant: VariantRef;
  /** Element output pixels, or cutting-picture pixels when `stance` is set. */
  picture: PixelPicture;
  effects?: Effects<PixelPicture>;
  /** Optional named alternate pictures for an uncut rig (separate picture IDs). */
  pictures?: Readonly<
    Record<string, { pictureId: string; picture: PixelPicture }>
  >;
  stance?: RigStanceInput;
  cuts?: {
    /** Picture IDs assigned by the caller when it stores the returned pixels. */
    pictureId: string;
    effects?: Effects<string>;
    /** Back-to-front, with all pixel arrays registered to their part region. */
    parts: readonly CutPart[];
  };
};

export type RigBuildInput = RigPictureInput & {
  target: RigTarget;
  /** A bone whose far end holds artwork, such as a torso without leg bones, needs a tip.
   * Joints and tips are in element output pixels, or cutting-picture pixels when `stance` is set. */
  bones?: readonly Bone[];
};

export type RigBuild = {
  rig: Rig;
  packed?: { picture: PixelPicture; effects?: Effects<PixelPicture> };
};

type DrawPart = {
  id: string;
  region: Region;
  silhouette: Silhouette;
  coverage: Silhouette;
  bones?: readonly string[];
  softJoint?: true;
};
const boundsOf = ({ width, height }: Dimensions): Region => ({
  x: 0,
  y: 0,
  width,
  height,
});

function verifySize(picture: PixelPicture, size: Dimensions) {
  checkPixels(picture);
  if (picture.width !== size.width || picture.height !== size.height)
    throw new RangeError("Picture dimensions do not match its output region");
}

function hasVisiblePixels(picture: PixelPicture): boolean {
  for (let i = 3; i < picture.data.length; i += 4) {
    if (picture.data[i]! > 0) return true;
  }
  return false;
}

function partSilhouette(
  picture: PixelPicture,
  region: Region,
  extraPics: readonly PixelPicture[],
): Silhouette {
  if (hasVisiblePixels(picture) || extraPics.length === 0) {
    return new Silhouette(picture, region);
  }
  const visible = extraPics.find(hasVisiblePixels);
  if (!visible) return new Silhouette(picture, region);
  const minimum = extraPics.some((pic) =>
    pic.data.some((alpha, i) => i % 4 === 3 && alpha >= 8),
  )
    ? 8
    : 1;
  return new Silhouette(visible, region, minimum, extraPics);
}

function createParts(input: RigPictureInput, output: Dimensions): DrawPart[] {
  verifySize(input.picture, output);
  if (input.effects) {
    if (!input.variant.effects)
      throw new Error("Variant effects need picture IDs");
    verifySize(input.effects.shadow, output);
    verifySize(input.effects.glow, output);
  }
  if (!input.cuts) {
    const extraPics: PixelPicture[] = [];
    if (input.pictures) {
      const usedNames = new Map<string, string>();
      for (const [name, entry] of Object.entries(input.pictures)) {
        Id.parse(name);
        Id.parse(entry.pictureId);
        const collision =
          entry.pictureId === input.variant.id
            ? "own picture"
            : entry.pictureId === input.variant.effects?.shadow
              ? "shadow"
              : entry.pictureId === input.variant.effects?.glow
                ? "glow"
                : usedNames.has(entry.pictureId)
                  ? `named picture "${usedNames.get(entry.pictureId)}"`
                  : undefined;
        if (collision) {
          throw new Error(
            `Picture ID "${entry.pictureId}" is already used for ${collision} and cannot also be used for named picture "${name}"`,
          );
        }
        usedNames.set(entry.pictureId, name);
        verifySize(entry.picture, output);
        extraPics.push(entry.picture);
      }
    }
    return [
      {
        id: "body",
        region: boundsOf(output),
        silhouette: partSilhouette(input.picture, boundsOf(output), extraPics),
        coverage: new Silhouette(input.picture, boundsOf(output), 1, [
          ...(input.effects ? [input.effects.shadow, input.effects.glow] : []),
          ...extraPics,
        ]),
      },
    ];
  }
  if (input.pictures)
    throw new Error("Pass named pictures on each CutPart for a cut rig");
  const { parts, pictureId, effects } = input.cuts;
  Id.parse(pictureId);
  if (effects) {
    Id.parse(effects.shadow);
    Id.parse(effects.glow);
    if (new Set([pictureId, effects.shadow, effects.glow]).size !== 3)
      throw new Error("Packed picture and effects must have distinct IDs");
  }
  if (!parts.length) throw new Error("Expected at least one cut part");
  return parts.map(
    ({
      id,
      region: inputRegion,
      picture,
      effects: pixels,
      boneIds,
      softJoint,
      pictures,
    }) => {
      const region = Region.parse(inputRegion);
      if (!contains(output, region))
        throw new RangeError("Cut part exceeds the picture");
      verifySize(picture, region);
      if (pixels) {
        if (!effects) throw new Error("Packed effects need picture IDs");
        verifySize(pixels.shadow, region);
        verifySize(pixels.glow, region);
      }
      const extraPics: PixelPicture[] = [];
      if (pictures) {
        for (const [name, alt] of Object.entries(pictures)) {
          Id.parse(name);
          verifySize(alt, region);
          extraPics.push(alt);
        }
      }
      return {
        id: Id.parse(id),
        region,
        silhouette: partSilhouette(picture, region, extraPics),
        coverage: new Silhouette(picture, region, 1, [
          ...(pixels ? [pixels.shadow, pixels.glow] : []),
          ...extraPics,
        ]),
        ...(boneIds && { bones: boneIds }),
        ...(softJoint && { softJoint: true as const }),
      };
    },
  );
}

function jointsFor(parts: readonly DrawPart[]): Bone[] {
  const body = parts.reduce((largest, part) =>
    part.silhouette.pixels.length > largest.silhouette.pixels.length
      ? part
      : largest,
  );
  const shape = body.silhouette;
  const joint = shape.point(shape.closest(shape.center));
  const root = { id: body.id, name: body.id, joint };
  if (parts.length === 1) {
    const tip = shape.farthest(joint);
    const hinge = shape.point(
      shape.closest({ x: (joint.x + tip.x) / 2, y: (joint.y + tip.y) / 2 }),
    );
    if (hinge.x === joint.x && hinge.y === joint.y) return [{ ...root, tip }];
    const end = {
      id: root.id + "-end",
      name: root.name + " end",
      parentId: root.id,
      joint: hinge,
      tip,
    };
    return [root, end];
  }
  return [
    { ...root, tip: shape.farthest(joint) },
    ...parts
      .filter((part) => part !== body)
      .map(({ id, silhouette }) => {
        const contact = silhouette.point(silhouette.closest(joint));
        return {
          id,
          name: id,
          parentId: root.id,
          joint: contact,
          tip: silhouette.farthest(contact),
        };
      }),
  ];
}

/** Place a baseline chain in the whole silhouette, or a hinge and tip for each named cut. */
export function placeJoints(input: RigPictureInput): Bone[] {
  const output = VariantRef.parse(input.variant).crop.output;
  return jointsFor(createParts(input, input.stance?.size ?? output));
}

function pack(
  cuts: NonNullable<RigPictureInput["cuts"]>,
  margin = 1,
  powerOfTwo = false,
) {
  const step = margin * 2;
  const items: {
    partIndex: number;
    name?: string;
    width: number;
    height: number;
    picture: PixelPicture;
    effects?: Effects<PixelPicture>;
  }[] = cuts.parts.map((part, partIndex) => ({
    partIndex,
    width: part.region.width,
    height: part.region.height,
    picture: part.picture,
    ...(part.effects && { effects: part.effects }),
  }));
  cuts.parts.forEach((part, partIndex) => {
    if (!part.pictures) return;
    for (const name of Object.keys(part.pictures).sort()) {
      items.push({
        partIndex,
        name,
        width: part.region.width,
        height: part.region.height,
        picture: part.pictures[name]!,
      });
    }
  });
  let width = 0;
  let height = 0;
  const area = items.reduce(
    (sum, { width: w, height: h }) => sum + (w + step) * (h + step),
    0,
  );
  const rowWidth = Math.max(
    Math.ceil(Math.sqrt(area)),
    ...items.map(({ width: w }) => w + step),
  );
  let x = 0,
    y = 0,
    rowHeight = 0;
  const placed = items.map(({ width: w, height: h }): Region => {
    if (x + w + step > rowWidth) {
      x = 0;
      y += rowHeight;
      rowHeight = 0;
    }
    const region = { x: x + margin, y: y + margin, width: w, height: h };
    rowHeight = Math.max(rowHeight, h + step);
    x += w + step;
    width = Math.max(width, x);
    height = y + rowHeight;
    return region;
  });
  if (powerOfTwo) {
    width = 2 ** Math.ceil(Math.log2(width));
    height = 2 ** Math.ceil(Math.log2(height));
    if (width > 4096 || height > 4096) {
      throw new RangeError(
        `Stance atlas ${width}x${height} exceeds the 4096x4096 texture limit`,
      );
    }
  }
  const size = { width, height };
  const atlas = (
    source: (item: (typeof items)[number]) => PixelPicture | undefined,
  ): PixelPicture => {
    const data = new Uint8Array(width * height * 4);
    items.forEach((item, i) => {
      const pixels = source(item);
      if (!pixels) return;
      const region = placed[i]!;
      for (let row = 0; row < region.height; row++) {
        const stride = region.width * 4;
        data.set(
          pixels.data.subarray(row * stride, (row + 1) * stride),
          ((region.y + row) * width + region.x) * 4,
        );
      }
    });
    return { ...size, data };
  };
  const picture = atlas((item) => item.picture);
  const effects = cuts.effects && {
    shadow: atlas((item) => item.effects?.shadow),
    glow: atlas((item) => item.effects?.glow),
  };
  const regions = placed.slice(0, cuts.parts.length);
  const alternates: (Record<string, Region> | undefined)[] = Array.from(
    { length: cuts.parts.length },
    () => undefined,
  );
  for (let i = cuts.parts.length; i < items.length; i++) {
    const { partIndex, name } = items[i]!;
    const map = alternates[partIndex] ?? {};
    map[name!] = placed[i]!;
    alternates[partIndex] = map;
  }
  return {
    size,
    regions,
    alternates,
    pixels: { picture, ...(effects && { effects }) },
  };
}

function packMargin(
  stanceScale: number | undefined,
  hasNamedPictures: boolean,
): number {
  if (stanceScale === undefined && !hasNamedPictures) return 1;
  const scale = (stanceScale ?? 1) * (hasNamedPictures ? 0.25 : 1);
  return scale < 1 ? Math.max(2, Math.ceil(4 / scale)) : 2;
}

/** Build a fitted rig without decoding images or changing the input buffers. */
export function buildRig(input: RigBuildInput): RigBuild {
  const variant = VariantRef.parse(input.variant);
  const target = RigTarget.parse(input.target);
  if (input.stance) {
    const stanceIssue = stancePartProblem(
      variant.id,
      Boolean(input.cuts),
      input.cuts?.pictureId ?? variant.id,
    );
    if (stanceIssue) throw new Error(problemMessage(stanceIssue));
    if (input.effects) throw new Error(problemMessage("stance-uncut-effects"));
  }
  const parts = createParts(input, input.stance?.size ?? variant.crop.output);
  if (new Set(parts.map(({ id }) => id)).size !== parts.length)
    throw new Error("Duplicate cut part ID");
  const bones = Rig.shape.bones.parse(input.bones ?? jointsFor(parts));
  if (boneOrder(bones).length !== bones.length)
    throw new Error("Expected unique bones with an acyclic hierarchy");
  const boneById = new Map(bones.map((bone) => [bone.id, bone]));
  const eligibility = parts.map(({ id, bones: ids, softJoint }) => {
    const eligible = ids
      ? ids.map((boneId) => {
          const bone = boneById.get(boneId);
          if (!bone) throw new Error("Unknown bone for " + id + ": " + boneId);
          return bone;
        })
      : input.cuts && boneById.has(id)
        ? [boneById.get(id)!]
        : bones;
    if (!eligible.length || new Set(eligible).size !== eligible.length)
      throw new Error("Expected distinct bones for " + id);
    if (softJoint && (eligible.length !== 1 || !eligible[0]!.parentId))
      throw new Error("Soft joint requires a single bone with a parent: " + id);
    return eligible;
  });
  const softTips = new Map<string, Point>();
  for (const [index, part] of parts.entries()) {
    if (!part.softJoint) continue;
    const bone = boneById.get(eligibility[index]![0]!.id)!;
    let tip = bone.tip;
    if (!tip) {
      const children = bones.filter(({ parentId }) => parentId === bone.id);
      if (children.length !== 1) {
        throw new Error(
          "Soft joint bone needs a tip or a single child bone: " + bone.id,
        );
      }
      tip = children[0]!.joint;
    }
    if (Math.hypot(tip.x - bone.joint.x, tip.y - bone.joint.y) === 0) {
      throw new Error(
        "Soft joint bone direction must have nonzero length: " + bone.id,
      );
    }
    softTips.set(bone.id, tip);
  }
  const tips = new Map<string, NonNullable<Bone["tip"]>>();
  for (const { silhouette, index } of parts
    .map(({ silhouette }, index) => ({ silhouette, index }))
    .sort((a, b) => b.silhouette.pixels.length - a.silhouette.pixels.length)) {
    const eligible = eligibility[index]!;
    if (
      eligible.some(
        ({ id, tip }) =>
          !tip &&
          !tips.has(id) &&
          !bones.some(({ parentId }) => parentId === id),
      )
    ) {
      for (const [id, tip] of findTips(silhouette, bones, eligible)) {
        if (!tips.has(id)) tips.set(id, tip);
      }
    }
  }
  const fitted = bones.map((bone) => {
    const tip = tips.get(bone.id);
    return tip ? { ...bone, tip } : bone;
  });
  const fittedById = new Map(fitted.map((bone) => [bone.id, bone]));
  const hasNamedPictures = Boolean(
    input.cuts?.parts.some(
      (part) => part.pictures && Object.keys(part.pictures).length > 0,
    ),
  );
  const margin = packMargin(input.stance?.scale, hasNamedPictures);
  const packed = input.cuts && pack(input.cuts, margin, Boolean(input.stance));
  const rigidMeshes = parts.map(({ region, silhouette, coverage }, index) => {
    const eligible = eligibility[index]!.map(({ id }) => fittedById.get(id)!);
    return {
      shape: coverage,
      region,
      joints: eligible.flatMap(({ joint, tip }) =>
        tip ? [joint, tip] : [joint],
      ),
      weightAt: weightSampler(silhouette, fitted, eligible),
    };
  });
  const hasSoft = parts.some((p) => p.softJoint);
  const hasRigid = parts.some((p) => !p.softJoint);
  const meshes = parts.map(
    ({ region, silhouette, coverage, softJoint }, index) => {
      const eligible = eligibility[index]!.map(({ id }) => fittedById.get(id)!);
      if (!softJoint) return rigidMeshes[index]!;
      const bone = eligible[0]!;
      const tip = softTips.get(bone.id)!;
      return {
        shape: coverage,
        region,
        joints: [bone.joint, tip],
        weightAt: softJointSampler(silhouette, bone, bone.parentId!, tip),
      };
    },
  );
  let shapes: ReturnType<typeof meshShapes>;
  if (hasSoft && hasRigid) {
    const baseline = meshShapes(rigidMeshes, 220);
    let rigidPoints = 0;
    const softIndices: number[] = [];
    for (let i = 0; i < parts.length; i++) {
      if (parts[i]!.softJoint) softIndices.push(i);
      else rigidPoints += baseline[i]!.points.length;
    }
    const softShapes = meshShapes(
      softIndices.map((i) => meshes[i]!),
      220 - rigidPoints,
    );
    shapes = baseline.slice();
    softIndices.forEach((partIdx, sIdx) => {
      shapes[partIdx] = softShapes[sIdx]!;
    });
  } else {
    shapes = meshShapes(meshes, 220);
  }
  const rigParts = parts.map(({ id, region, softJoint }, index): Part => {
    const { points, indices } = shapes[index]!;
    const weights = meshes[index]!.weightAt;
    const placed = points.map(({ x, y }) => ({
      x: x + region.x,
      y: y + region.y,
    }));
    const altRegions = packed?.alternates[index];
    const partPictures = altRegions
      ? Object.fromEntries(
          Object.entries(altRegions).map(([name, altRegion]) => [
            name,
            {
              pictureId: input.cuts!.pictureId,
              packed: { size: packed.size, region: altRegion },
            },
          ]),
        )
      : !input.cuts && input.pictures && Object.keys(input.pictures).length > 0
        ? Object.fromEntries(
            Object.entries(input.pictures).map(([name, { pictureId }]) => [
              name,
              { pictureId },
            ]),
          )
        : undefined;
    return {
      id,
      region,
      pictureId: input.cuts?.pictureId ?? variant.id,
      ...(packed && {
        packed: { size: packed.size, region: packed.regions[index]! },
      }),
      ...(input.cuts?.effects && { effects: input.cuts.effects }),
      ...(softJoint && { softJoint: eligibility[index]![0]!.id }),
      ...(partPictures && { pictures: partPictures }),
      mesh: {
        indices,
        vertices: placed.map((point) => [point.x, point.y, weights(point)]),
      },
    };
  });
  const rig = Rig.parse({
    target,
    variant,
    bones: fitted,
    parts: rigParts,
    ...(input.stance && {
      stance: {
        size: input.stance.size,
        offset: input.stance.offset,
        scale: input.stance.scale,
        turns: input.stance.turns ?? {},
      },
    }),
  });
  const issue = problems({ schemaVersion: 1, rigs: [rig], clips: [] })[0];
  if (issue) throw new Error(issue.message);
  return { rig, ...(packed && { packed: packed.pixels }) };
}

/** Match new geometry by name, keeping the existing target, hierarchy and clip bindings. */
export function refitRig(
  previous: Rig,
  input: RigPictureInput & {
    joints: readonly Pick<Bone, "name" | "joint" | "tip">[];
  },
): RigBuild {
  const byName = new Map(
    input.joints.map((placement) => [placement.name.trim(), placement]),
  );
  if (
    byName.size !== input.joints.length ||
    byName.size !== previous.bones.length
  )
    throw new Error("Refitting requires one joint placement per bone name");
  const bones = previous.bones.map(({ id, name, parentId }) => {
    const key = name.trim();
    const placement = byName.get(key);
    if (!placement)
      throw new Error("Missing or ambiguous refit joint: " + name);
    byName.delete(key);
    const { joint, tip } = placement;
    return {
      id,
      name,
      joint,
      ...(parentId !== undefined && { parentId }),
      ...(tip && { tip }),
    };
  });
  const cuts = input.cuts && {
    ...input.cuts,
    parts: input.cuts.parts.map((part) => {
      const old = previous.parts.find(({ id }) => id === part.id);
      if (!old) return part;
      const softJoint = part.softJoint ?? old.softJoint !== undefined;
      if (part.boneIds) {
        return softJoint ? { ...part, softJoint } : part;
      }
      if (old.softJoint !== undefined) {
        return {
          ...part,
          boneIds: [old.softJoint],
          softJoint,
        };
      }
      const used = new Set(
        old.mesh.vertices.flatMap(([, , weights]) => weights.map(([id]) => id)),
      );
      const boneIds = bones
        .filter(({ id }) => used.has(id))
        .map(({ id }) => id);
      if (softJoint && boneIds.length !== 1) {
        throw new Error(
          "Soft joint requires a single bone with a parent: " + part.id,
        );
      }
      return {
        ...part,
        boneIds,
        ...(softJoint && { softJoint }),
      };
    }),
  };
  const stance = input.stance && {
    ...input.stance,
    turns:
      input.stance.turns ??
      Object.fromEntries(
        Object.entries(previous.stance?.turns ?? {}).filter(([id]) =>
          bones.some((b) => b.id === id),
        ),
      ),
  };
  const nextInput: RigBuildInput = {
    ...input,
    ...(cuts && { cuts }),
    target: previous.target,
    bones,
  };
  if (stance) nextInput.stance = stance;
  else delete nextInput.stance;
  return buildRig(nextInput);
}
