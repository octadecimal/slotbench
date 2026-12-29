import type { Clip } from "./clip.js";
import type { RigTarget } from "./rig.js";

export type ClipSubject = RigTarget | { kind: "scene" };

export function clipSubject(clip: Clip): ClipSubject {
  return clip.kind === "movement" ? clip.target : { kind: "scene" };
}
