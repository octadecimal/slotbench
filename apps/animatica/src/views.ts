import type { ComponentType } from "react";
import { SceneRail } from "./views/scene/rail.tsx";

export type ViewRegion =
  "top" | "toolbar" | "rail" | "scene" | "details" | "time" | "moments";

export type ViewRegistry = Readonly<
  Partial<Record<ViewRegion, readonly ComponentType[]>>
>;

export const views: ViewRegistry = {
  rail: [SceneRail],
};
