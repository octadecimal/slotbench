import type { ComponentType } from "react";
import { SceneRail } from "./views/scene/rail.tsx";
import { DemoDownloadMeter } from "./views/top/download-meter.tsx";

export type ViewRegion =
  "top" | "toolbar" | "rail" | "scene" | "details" | "time" | "moments";

export type ViewRegistry = Readonly<
  Partial<Record<ViewRegion, readonly ComponentType[]>>
>;

// A rail view's scrolling list carries the .rail-list class.
export const views: ViewRegistry = {
  top: [DemoDownloadMeter],
  rail: [SceneRail],
};
