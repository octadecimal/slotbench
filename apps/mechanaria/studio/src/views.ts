import { Board, BoardLabel, opensBoard } from "mechanaria-studio-group-face";
import { Inspector, opensInspector } from "mechanaria-studio-inspector";
import { ModeMapLabel, ModeMapView } from "mechanaria-studio-mode-map";
import {
  Orchestration,
  opensOrchestration,
} from "mechanaria-studio-orchestration";
import { Issues, IssuesLabel, opensIssues } from "mechanaria-studio-problems";
import { Modules, Scenes } from "mechanaria-studio-rail";
import { RoundView } from "mechanaria-studio-round";
import {
  opensSoundBank,
  SoundBank,
  SoundBankLabel,
} from "mechanaria-studio-sound-bank";
import type { View } from "./view.ts";

export const views: readonly View[] = [
  { id: "modules", place: "rail", title: "Modules", Component: Modules },
  { id: "scenes", place: "rail", title: "Scenes", Component: Scenes },
  // Centre · Mode map
  {
    id: "mode-map",
    place: "centre",
    title: "Mode map",
    Label: ModeMapLabel,
    Component: ModeMapView,
    opens: (target) => target.kind === "mode-map",
  },
  // Centre · Board
  {
    id: "board",
    place: "centre",
    title: "Board",
    Label: BoardLabel,
    Component: Board,
    opens: opensBoard,
  },
  // Inspector · Inspector
  {
    id: "inspector",
    place: "inspector",
    title: "Inspector",
    Component: Inspector,
    opens: opensInspector,
  },
  // Inspector · Issues
  {
    id: "issues",
    place: "inspector",
    title: "Issues",
    Label: IssuesLabel,
    Component: Issues,
    opens: opensIssues,
  },
  // Dock · Round
  { id: "round", place: "dock", title: "Round", Component: RoundView },
  {
    id: "orchestration",
    place: "dock",
    title: "Orchestration",
    Component: Orchestration,
    opens: opensOrchestration,
  },
  // Dock · Sound bank
  {
    id: "sound-bank",
    place: "dock",
    title: "Sound bank",
    Label: SoundBankLabel,
    Component: SoundBank,
    opens: opensSoundBank,
  },
];
