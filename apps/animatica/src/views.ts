import type { ComponentType } from "react";
import { SceneRail } from "./views/scene/rail.tsx";

export type ViewRegion = "rail" | "scene" | "details" | "time" | "moments";

export const views: Readonly<Partial<Record<ViewRegion, ComponentType>>> = {
  rail: SceneRail,
};
