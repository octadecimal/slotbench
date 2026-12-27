import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import type { Rig } from "@slotbench/motion";
import {
  buildRig,
  placeJoints,
  type PixelPicture,
  type RigPictureInput,
} from "@slotbench/motion/build";
import type { VariantRef } from "@slotbench/scene";
import type { MarkedJoint, SubjectDef } from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE_DIR = join(
  HERE,
  "..",
  "..",
  "..",
  "..",
  "..",
  "docs",
  "plans",
  "evidence",
  "animatica-foundation",
  "motion-trial",
);

const pixelCache = new Map<string, PixelPicture>();

export async function preloadWebpPixels(name: string): Promise<PixelPicture> {
  const cached = pixelCache.get(name);
  if (cached) return cached;
  const webpPath = join(EVIDENCE_DIR, "subjects", `${name}.webp`);
  const { data, info } = await sharp(webpPath)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pic: PixelPicture = {
    width: info.width,
    height: info.height,
    data: new Uint8Array(data),
  };
  pixelCache.set(name, pic);
  return pic;
}

export function loadFixturePixels(name: string): PixelPicture {
  const cached = pixelCache.get(name);
  if (!cached) {
    throw new Error(`Pixels not preloaded for "${name}"`);
  }
  return cached;
}

const PRELOAD_NAMES = [
  "gen-scarab",
  "emerald-crown",
  "gen-wizard",
  "gen-wizard-body",
  "gen-wizard-arm",
  "clockwork-owl",
  "coral-knight",
  "coral-knight-body",
  "coral-knight-arm",
  "gen-lantern",
  "treasure-chest",
  "treasure-chest-body",
  "treasure-chest-lid",
  "gen-palm",
];
await Promise.all(PRELOAD_NAMES.map((n) => preloadWebpPixels(n)));

export function subjectImageAbsPath(relPath: string): string {
  return join(EVIDENCE_DIR, relPath);
}

function makeVariant(id: string): VariantRef {
  return {
    id: `${id}-v1`,
    assetId: `${id}-asset`,
    sourceId: `${id}-pic`,
    crop: {
      source: { width: 768, height: 768 },
      region: { x: 0, y: 0, width: 768, height: 768 },
      output: { width: 768, height: 768 },
    },
    pivot: { x: 384, y: 384 },
  };
}

type PartSpec = {
  id: string;
  fixtureName: string;
  boneIds: readonly string[];
};

function makeRigInput(
  id: string,
  fixtureName: string,
  parts?: readonly PartSpec[],
): RigPictureInput {
  const variant = makeVariant(id);
  const picture = loadFixturePixels(fixtureName);
  if (!parts) {
    return { variant, picture };
  }
  return {
    variant,
    picture,
    cuts: {
      pictureId: `${id}-atlas`,
      parts: parts.map((p) => ({
        id: p.id,
        region: { x: 0, y: 0, width: 768, height: 768 },
        picture: loadFixturePixels(p.fixtureName),
        boneIds: p.boneIds,
      })),
    },
  };
}

function buildSubjectRig(
  id: string,
  kind: "element" | "symbol",
  bones: readonly MarkedJoint[],
  fixtureName: string,
  parts?: readonly PartSpec[],
): { rig: Rig; baselineJoints: ReturnType<typeof placeJoints> } {
  const picInput = makeRigInput(id, fixtureName, parts);
  const built = buildRig({
    ...picInput,
    target: { kind, id },
    bones: bones.map((b) => ({
      id: b.id,
      name: b.name,
      ...(b.parentId ? { parentId: b.parentId } : {}),
      joint: b.joint,
      ...(b.tip ? { tip: b.tip } : {}),
    })),
  });
  const baselineJoints = placeJoints(picInput);
  return { rig: built.rig, baselineJoints };
}

const scarabJoints: MarkedJoint[] = [
  {
    id: "root",
    name: "root",
    description: "base of scarab shell",
    joint: { x: 385, y: 660 },
    tip: { x: 385, y: 580 },
  },
  {
    id: "shell",
    name: "shell",
    description: "central emerald body",
    parentId: "root",
    joint: { x: 385, y: 465 },
    tip: { x: 385, y: 315 },
  },
  {
    id: "crest",
    name: "crest",
    description: "head and curved horns",
    parentId: "shell",
    joint: { x: 385, y: 245 },
    tip: { x: 385, y: 120 },
  },
];

const crownJoints: MarkedJoint[] = [
  {
    id: "root",
    name: "root",
    description: "bottom rim of crown",
    joint: { x: 384, y: 615 },
    tip: { x: 384, y: 515 },
  },
  {
    id: "crown",
    name: "crown",
    description: "central emerald arch",
    parentId: "root",
    joint: { x: 384, y: 465 },
    tip: { x: 384, y: 280 },
  },
  {
    id: "finial",
    name: "finial",
    description: "top cross finial",
    parentId: "crown",
    joint: { x: 384, y: 215 },
    tip: { x: 384, y: 80 },
  },
];

const wizardJoints: MarkedJoint[] = [
  {
    id: "root",
    name: "root",
    description: "where it stands between boots",
    joint: { x: 388, y: 705 },
    tip: { x: 388, y: 560 },
  },
  {
    id: "body",
    name: "body",
    description: "waist belt",
    parentId: "root",
    joint: { x: 388, y: 400 },
    tip: { x: 388, y: 280 },
  },
  {
    id: "head",
    name: "head",
    description: "neck below fox chin",
    parentId: "body",
    joint: { x: 392, y: 235 },
    tip: { x: 392, y: 55 },
  },
  {
    id: "arm",
    name: "arm",
    description: "front crossed sleeve and orb",
    parentId: "body",
    joint: { x: 322, y: 312 },
    tip: { x: 455, y: 335 },
  },
];

const owlJoints: MarkedJoint[] = [
  {
    id: "root",
    name: "root",
    description: "where it stands on talons",
    joint: { x: 384, y: 695 },
    tip: { x: 384, y: 590 },
  },
  {
    id: "body",
    name: "body",
    description: "center of keyhole chest",
    parentId: "root",
    joint: { x: 384, y: 465 },
    tip: { x: 384, y: 350 },
  },
  {
    id: "head",
    name: "head",
    description: "neck below beak",
    parentId: "body",
    joint: { x: 384, y: 335 },
    tip: { x: 384, y: 85 },
  },
  {
    id: "left_wing",
    name: "left_wing",
    description: "viewer-left shoulder",
    parentId: "body",
    joint: { x: 258, y: 365 },
    tip: { x: 195, y: 555 },
  },
  {
    id: "right_wing",
    name: "right_wing",
    description: "viewer-right shoulder",
    parentId: "body",
    joint: { x: 510, y: 365 },
    tip: { x: 565, y: 555 },
  },
];

const knightJoints: MarkedJoint[] = [
  {
    id: "root",
    name: "root",
    description: "where it stands on webbed feet",
    joint: { x: 384, y: 642 },
    tip: { x: 384, y: 555 },
  },
  {
    id: "body",
    name: "body",
    description: "gold waist belt",
    parentId: "root",
    joint: { x: 384, y: 505 },
    tip: { x: 384, y: 375 },
  },
  {
    id: "head",
    name: "head",
    description: "neck below frog chin",
    parentId: "body",
    joint: { x: 384, y: 350 },
    tip: { x: 384, y: 120 },
  },
  {
    id: "trident_arm",
    name: "trident_arm",
    description: "viewer-right shoulder holding trident",
    parentId: "body",
    joint: { x: 496, y: 395 },
    tip: { x: 553, y: 125 },
  },
];

const lanternJoints: MarkedJoint[] = [
  {
    id: "root",
    name: "root",
    description: "where it hangs from top chain",
    joint: { x: 378, y: 45 },
    tip: { x: 378, y: 175 },
  },
  {
    id: "housing",
    name: "housing",
    description: "top of brass lantern body",
    parentId: "root",
    joint: { x: 378, y: 225 },
    tip: { x: 378, y: 505 },
  },
  {
    id: "tassel",
    name: "tassel",
    description: "ring above plum tassel",
    parentId: "housing",
    joint: { x: 378, y: 555 },
    tip: { x: 378, y: 705 },
  },
];

const chestJoints: MarkedJoint[] = [
  {
    id: "root",
    name: "root",
    description: "bottom base of chest",
    joint: { x: 384, y: 625 },
    tip: { x: 384, y: 450 },
  },
  {
    id: "lid",
    name: "lid",
    description: "hinge seam of domed lid",
    parentId: "root",
    joint: { x: 384, y: 390 },
    tip: { x: 384, y: 195 },
  },
];

const palmJoints: MarkedJoint[] = [
  {
    id: "root",
    name: "root",
    description: "where trunk meets ground roots",
    joint: { x: 355, y: 695 },
    tip: { x: 405, y: 515 },
  },
  {
    id: "trunk",
    name: "trunk",
    description: "mid-trunk bend",
    parentId: "root",
    joint: { x: 412, y: 475 },
    tip: { x: 385, y: 265 },
  },
  {
    id: "canopy",
    name: "canopy",
    description: "top of trunk where fronds meet",
    parentId: "trunk",
    joint: { x: 385, y: 245 },
    tip: { x: 395, y: 75 },
  },
];

const scarabBuilt = buildSubjectRig(
  "gen-scarab",
  "symbol",
  scarabJoints,
  "gen-scarab",
);
const crownBuilt = buildSubjectRig(
  "emerald-crown",
  "symbol",
  crownJoints,
  "emerald-crown",
);
const wizardBuilt = buildSubjectRig(
  "gen-wizard",
  "element",
  wizardJoints,
  "gen-wizard",
  [
    {
      id: "body",
      fixtureName: "gen-wizard-body",
      boneIds: ["root", "body", "head"],
    },
    { id: "arm", fixtureName: "gen-wizard-arm", boneIds: ["arm"] },
  ],
);
const owlBuilt = buildSubjectRig(
  "clockwork-owl",
  "element",
  owlJoints,
  "clockwork-owl",
);
const knightBuilt = buildSubjectRig(
  "coral-knight",
  "element",
  knightJoints,
  "coral-knight",
  [
    {
      id: "body",
      fixtureName: "coral-knight-body",
      boneIds: ["root", "body", "head"],
    },
    { id: "arm", fixtureName: "coral-knight-arm", boneIds: ["trident_arm"] },
  ],
);
const lanternBuilt = buildSubjectRig(
  "gen-lantern",
  "element",
  lanternJoints,
  "gen-lantern",
);
const chestBuilt = buildSubjectRig(
  "treasure-chest",
  "element",
  chestJoints,
  "treasure-chest",
  [
    { id: "body", fixtureName: "treasure-chest-body", boneIds: ["root"] },
    { id: "lid", fixtureName: "treasure-chest-lid", boneIds: ["lid"] },
  ],
);
const palmBuilt = buildSubjectRig(
  "gen-palm",
  "element",
  palmJoints,
  "gen-palm",
);

export type SubjectWithBaseline = SubjectDef & {
  baselineJoints: ReturnType<typeof placeJoints>;
  partFixtures: readonly { id: string; fixtureName: string }[];
};

export const SUBJECTS: readonly SubjectWithBaseline[] = [
  {
    id: "gen-scarab",
    name: "Golden Scarab",
    kind: "symbol",
    source: "trial",
    sourceDetail:
      "C:/code/animatica-trial/site/art/gen-scarab.png (Flux dev seed 430135 + BiRefNet)",
    imageRelPath: "subjects/gen-scarab.webp",
    bbox: { x: 85, y: 35, width: 606, height: 707 },
    markedJoints: scarabJoints,
    rig: scarabBuilt.rig,
    baselineJoints: scarabBuilt.baselineJoints,
    partFixtures: [{ id: "body", fixtureName: "gen-scarab" }],
  },
  {
    id: "emerald-crown",
    name: "Emerald Crown",
    kind: "symbol",
    source: "comfyui",
    sourceDetail:
      "ComfyUI flux1-dev-fp8.safetensors seed 530101 + BiRefNet-general",
    imageRelPath: "subjects/emerald-crown.webp",
    bbox: { x: 58, y: 66, width: 657, height: 594 },
    markedJoints: crownJoints,
    rig: crownBuilt.rig,
    baselineJoints: crownBuilt.baselineJoints,
    partFixtures: [{ id: "body", fixtureName: "emerald-crown" }],
  },
  {
    id: "gen-wizard",
    name: "Fox Wizard",
    kind: "character",
    source: "trial",
    sourceDetail:
      "C:/code/animatica-trial/site/art/gen-cut-body.png + gen-cut-arm.png (Flux dev seed 430132 + Kontext patch)",
    imageRelPath: "subjects/gen-wizard.webp",
    partImageRelPaths: [
      { id: "body", relPath: "subjects/gen-wizard-body.webp" },
      { id: "arm", relPath: "subjects/gen-wizard-arm.webp" },
    ],
    bbox: { x: 101, y: 16, width: 456, height: 738 },
    markedJoints: wizardJoints,
    rig: wizardBuilt.rig,
    baselineJoints: wizardBuilt.baselineJoints,
    partFixtures: [
      { id: "body", fixtureName: "gen-wizard-body" },
      { id: "arm", fixtureName: "gen-wizard-arm" },
    ],
  },
  {
    id: "clockwork-owl",
    name: "Clockwork Owl",
    kind: "character",
    source: "comfyui",
    sourceDetail:
      "ComfyUI flux1-dev-fp8.safetensors seed 530102 + BiRefNet-general",
    imageRelPath: "subjects/clockwork-owl.webp",
    bbox: { x: 156, y: 45, width: 453, height: 688 },
    markedJoints: owlJoints,
    rig: owlBuilt.rig,
    baselineJoints: owlBuilt.baselineJoints,
    partFixtures: [{ id: "body", fixtureName: "clockwork-owl" }],
  },
  {
    id: "coral-knight",
    name: "Coral Knight",
    kind: "character",
    source: "drawn-in-code",
    sourceDetail:
      "Procedural SVG rendered to 768x768 transparent RGBA via Chromium (2 cut parts: body + trident arm)",
    imageRelPath: "subjects/coral-knight.webp",
    partImageRelPaths: [
      { id: "body", relPath: "subjects/coral-knight-body.webp" },
      { id: "arm", relPath: "subjects/coral-knight-arm.webp" },
    ],
    bbox: { x: 223, y: 88, width: 371, height: 576 },
    markedJoints: knightJoints,
    rig: knightBuilt.rig,
    baselineJoints: knightBuilt.baselineJoints,
    partFixtures: [
      { id: "body", fixtureName: "coral-knight-body" },
      { id: "arm", fixtureName: "coral-knight-arm" },
    ],
  },
  {
    id: "gen-lantern",
    name: "Brass Lantern",
    kind: "prop",
    source: "trial",
    sourceDetail:
      "C:/code/animatica-trial/site/art/gen-lantern.png (Flux dev seed 430136 + BiRefNet)",
    imageRelPath: "subjects/gen-lantern.webp",
    bbox: { x: 279, y: 0, width: 201, height: 720 },
    markedJoints: lanternJoints,
    rig: lanternBuilt.rig,
    baselineJoints: lanternBuilt.baselineJoints,
    partFixtures: [{ id: "body", fixtureName: "gen-lantern" }],
  },
  {
    id: "treasure-chest",
    name: "Treasure Chest",
    kind: "prop",
    source: "drawn-in-code",
    sourceDetail:
      "Procedural SVG rendered to 768x768 transparent RGBA via Chromium (2 cut parts: body + lid)",
    imageRelPath: "subjects/treasure-chest.webp",
    partImageRelPaths: [
      { id: "body", relPath: "subjects/treasure-chest-body.webp" },
      { id: "lid", relPath: "subjects/treasure-chest-lid.webp" },
    ],
    bbox: { x: 140, y: 182, width: 488, height: 459 },
    markedJoints: chestJoints,
    rig: chestBuilt.rig,
    baselineJoints: chestBuilt.baselineJoints,
    partFixtures: [
      { id: "body", fixtureName: "treasure-chest-body" },
      { id: "lid", fixtureName: "treasure-chest-lid" },
    ],
  },
  {
    id: "gen-palm",
    name: "Tropical Palm",
    kind: "background",
    source: "trial",
    sourceDetail:
      "C:/code/animatica-trial/site/art/gen-palm.png (Flux dev seed 430137 + BiRefNet)",
    imageRelPath: "subjects/gen-palm.webp",
    bbox: { x: 124, y: 31, width: 542, height: 705 },
    markedJoints: palmJoints,
    rig: palmBuilt.rig,
    baselineJoints: palmBuilt.baselineJoints,
    partFixtures: [{ id: "body", fixtureName: "gen-palm" }],
  },
];

export function getSubject(id: string): SubjectWithBaseline {
  const s = SUBJECTS.find((entry) => entry.id === id);
  if (!s) throw new Error(`Unknown subject: ${id}`);
  return s;
}

export function subjectTextures(
  subject: SubjectWithBaseline,
): ReadonlyMap<string, PixelPicture> {
  const map = new Map<string, PixelPicture>();
  for (const spec of subject.partFixtures) {
    map.set(spec.id, loadFixturePixels(spec.fixtureName));
  }
  return map;
}
