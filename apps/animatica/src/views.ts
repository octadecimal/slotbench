import type { ComponentType } from "react";
import { DetailsPanel } from "./views/scene/details-panel.tsx";
import { DownloadMeter } from "./views/scene/download-meter.tsx";
import { FramesStrip } from "./views/scene/frames-strip.tsx";
import { MomentsBar } from "./views/scene/moments-bar.tsx";
import { MovementStrip } from "./views/scene/movement-strip.tsx";
import { SceneRail } from "./views/scene/rail.tsx";
import { SceneStage } from "./views/scene/stage.tsx";
import { SequenceStrip } from "./views/scene/sequence-strip.tsx";
import { SceneToolbar } from "./views/scene/toolbar.tsx";

export type ViewRegion =
  "top" | "toolbar" | "rail" | "scene" | "details" | "time" | "moments";

export type ViewRegistry = Readonly<
  Partial<Record<ViewRegion, readonly ComponentType[]>>
>;

// A rail view's scrolling list carries the .rail-list class.
export const views: ViewRegistry = {
  top: [DownloadMeter],
  rail: [SceneRail],
  toolbar: [SceneToolbar],
  scene: [SceneStage],
  time: [SequenceStrip, MovementStrip, FramesStrip],
  moments: [MomentsBar],
  details: [DetailsPanel],
};
