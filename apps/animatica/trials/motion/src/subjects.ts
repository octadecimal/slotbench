import type { Rig } from "@slotbench/motion";
import type { MarkedJoint, SubjectDef } from "./types.js";

function makeRectMesh(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  boneId: string,
): Rig["parts"][number]["mesh"] {
  return {
    vertices: [
      [x0, y0, [[boneId, 1]]],
      [x1, y0, [[boneId, 1]]],
      [x1, y1, [[boneId, 1]]],
      [x0, y1, [[boneId, 1]]],
    ],
    indices: [0, 1, 2, 0, 2, 3],
  };
}

function makeRig(
  id: string,
  kind: "element" | "symbol",
  bones: readonly MarkedJoint[],
  parts: readonly {
    id: string;
    pictureId: string;
    x: number;
    y: number;
    w: number;
    h: number;
    boneId: string;
  }[],
): Rig {
  return {
    target: { kind, id },
    variant: {
      id: `${id}-v1`,
      assetId: `${id}-asset`,
      sourceId: `${id}-pic`,
      crop: {
        source: { width: 768, height: 768 },
        region: { x: 0, y: 0, width: 768, height: 768 },
        output: { width: 768, height: 768 },
      },
      pivot: { x: 384, y: 384 },
    },
    bones: bones.map((b) => ({
      id: b.id,
      name: b.name,
      ...(b.parentId ? { parentId: b.parentId } : {}),
      joint: b.joint,
      ...(b.tip ? { tip: b.tip } : {}),
    })),
    parts: parts.map((p) => ({
      id: p.id,
      pictureId: p.pictureId,
      region: { x: p.x, y: p.y, width: p.w, height: p.h },
      mesh: makeRectMesh(p.x, p.y, p.x + p.w, p.y + p.h, p.boneId),
    })),
  };
}

const scarabJoints: MarkedJoint[] = [
  {
    id: "root",
    name: "root",
    joint: { x: 385, y: 660 },
    tip: { x: 385, y: 580 },
  },
  {
    id: "shell",
    name: "shell",
    parentId: "root",
    joint: { x: 385, y: 465 },
    tip: { x: 385, y: 315 },
  },
  {
    id: "crest",
    name: "crest",
    parentId: "shell",
    joint: { x: 385, y: 245 },
    tip: { x: 385, y: 120 },
  },
];

const crownJoints: MarkedJoint[] = [
  {
    id: "root",
    name: "root",
    joint: { x: 384, y: 615 },
    tip: { x: 384, y: 515 },
  },
  {
    id: "crown",
    name: "crown",
    parentId: "root",
    joint: { x: 384, y: 465 },
    tip: { x: 384, y: 280 },
  },
  {
    id: "finial",
    name: "finial",
    parentId: "crown",
    joint: { x: 384, y: 215 },
    tip: { x: 384, y: 80 },
  },
];

const wizardJoints: MarkedJoint[] = [
  {
    id: "root",
    name: "root",
    joint: { x: 388, y: 705 },
    tip: { x: 388, y: 560 },
  },
  {
    id: "body",
    name: "body",
    parentId: "root",
    joint: { x: 388, y: 495 },
    tip: { x: 388, y: 295 },
  },
  {
    id: "head",
    name: "head",
    parentId: "body",
    joint: { x: 392, y: 235 },
    tip: { x: 392, y: 55 },
  },
  {
    id: "arm",
    name: "arm",
    parentId: "body",
    joint: { x: 322, y: 312 },
    tip: { x: 455, y: 335 },
  },
];

const owlJoints: MarkedJoint[] = [
  {
    id: "root",
    name: "root",
    joint: { x: 384, y: 695 },
    tip: { x: 384, y: 590 },
  },
  {
    id: "body",
    name: "body",
    parentId: "root",
    joint: { x: 384, y: 465 },
    tip: { x: 384, y: 320 },
  },
  {
    id: "head",
    name: "head",
    parentId: "body",
    joint: { x: 384, y: 270 },
    tip: { x: 384, y: 85 },
  },
  {
    id: "left_wing",
    name: "left_wing",
    parentId: "body",
    joint: { x: 258, y: 365 },
    tip: { x: 195, y: 555 },
  },
  {
    id: "right_wing",
    name: "right_wing",
    parentId: "body",
    joint: { x: 510, y: 365 },
    tip: { x: 565, y: 555 },
  },
];

const knightJoints: MarkedJoint[] = [
  {
    id: "root",
    name: "root",
    joint: { x: 384, y: 642 },
    tip: { x: 384, y: 555 },
  },
  {
    id: "body",
    name: "body",
    parentId: "root",
    joint: { x: 384, y: 505 },
    tip: { x: 384, y: 375 },
  },
  {
    id: "head",
    name: "head",
    parentId: "body",
    joint: { x: 384, y: 350 },
    tip: { x: 384, y: 120 },
  },
  {
    id: "trident_arm",
    name: "trident_arm",
    parentId: "body",
    joint: { x: 496, y: 395 },
    tip: { x: 553, y: 125 },
  },
];

const lanternJoints: MarkedJoint[] = [
  {
    id: "root",
    name: "root",
    joint: { x: 378, y: 45 },
    tip: { x: 378, y: 175 },
  },
  {
    id: "housing",
    name: "housing",
    parentId: "root",
    joint: { x: 378, y: 225 },
    tip: { x: 378, y: 505 },
  },
  {
    id: "tassel",
    name: "tassel",
    parentId: "housing",
    joint: { x: 378, y: 555 },
    tip: { x: 378, y: 705 },
  },
];

const chestJoints: MarkedJoint[] = [
  {
    id: "root",
    name: "root",
    joint: { x: 384, y: 625 },
    tip: { x: 384, y: 450 },
  },
  {
    id: "lid",
    name: "lid",
    parentId: "root",
    joint: { x: 384, y: 390 },
    tip: { x: 384, y: 195 },
  },
];

const palmJoints: MarkedJoint[] = [
  {
    id: "root",
    name: "root",
    joint: { x: 355, y: 695 },
    tip: { x: 405, y: 515 },
  },
  {
    id: "trunk",
    name: "trunk",
    parentId: "root",
    joint: { x: 412, y: 475 },
    tip: { x: 385, y: 265 },
  },
  {
    id: "canopy",
    name: "canopy",
    parentId: "trunk",
    joint: { x: 385, y: 245 },
    tip: { x: 395, y: 75 },
  },
];

export const SUBJECTS: readonly SubjectDef[] = [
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
    rig: makeRig("gen-scarab", "symbol", scarabJoints, [
      {
        id: "body",
        pictureId: "gen-scarab-pic",
        x: 0,
        y: 0,
        w: 768,
        h: 768,
        boneId: "shell",
      },
    ]),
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
    rig: makeRig("emerald-crown", "symbol", crownJoints, [
      {
        id: "body",
        pictureId: "emerald-crown-pic",
        x: 0,
        y: 0,
        w: 768,
        h: 768,
        boneId: "crown",
      },
    ]),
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
    rig: makeRig("gen-wizard", "element", wizardJoints, [
      {
        id: "body",
        pictureId: "gen-wizard-body-pic",
        x: 0,
        y: 0,
        w: 768,
        h: 768,
        boneId: "body",
      },
      {
        id: "arm",
        pictureId: "gen-wizard-arm-pic",
        x: 260,
        y: 256,
        w: 240,
        h: 160,
        boneId: "arm",
      },
    ]),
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
    rig: makeRig("clockwork-owl", "element", owlJoints, [
      {
        id: "body",
        pictureId: "clockwork-owl-pic",
        x: 0,
        y: 0,
        w: 768,
        h: 768,
        boneId: "body",
      },
    ]),
  },
  {
    id: "coral-knight",
    name: "Coral Knight",
    kind: "character",
    source: "drawn-in-code",
    sourceDetail:
      "Procedural SVG rendered to 768x768 transparent RGBA via Chromium",
    imageRelPath: "subjects/coral-knight.webp",
    bbox: { x: 223, y: 88, width: 371, height: 576 },
    markedJoints: knightJoints,
    rig: makeRig("coral-knight", "element", knightJoints, [
      {
        id: "body",
        pictureId: "coral-knight-pic",
        x: 0,
        y: 0,
        w: 768,
        h: 768,
        boneId: "body",
      },
    ]),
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
    rig: makeRig("gen-lantern", "element", lanternJoints, [
      {
        id: "body",
        pictureId: "gen-lantern-pic",
        x: 0,
        y: 0,
        w: 768,
        h: 768,
        boneId: "housing",
      },
    ]),
  },
  {
    id: "treasure-chest",
    name: "Treasure Chest",
    kind: "prop",
    source: "drawn-in-code",
    sourceDetail:
      "Procedural SVG rendered to 768x768 transparent RGBA via Chromium",
    imageRelPath: "subjects/treasure-chest.webp",
    bbox: { x: 140, y: 182, width: 488, height: 459 },
    markedJoints: chestJoints,
    rig: makeRig("treasure-chest", "element", chestJoints, [
      {
        id: "body",
        pictureId: "treasure-chest-pic",
        x: 0,
        y: 0,
        w: 768,
        h: 768,
        boneId: "root",
      },
    ]),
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
    rig: makeRig("gen-palm", "element", palmJoints, [
      {
        id: "body",
        pictureId: "gen-palm-pic",
        x: 0,
        y: 0,
        w: 768,
        h: 768,
        boneId: "trunk",
      },
    ]),
  },
];

export function getSubject(id: string): SubjectDef {
  const s = SUBJECTS.find((entry) => entry.id === id);
  if (!s) throw new Error(`Unknown subject: ${id}`);
  return s;
}
