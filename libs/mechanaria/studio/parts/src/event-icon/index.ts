import type { IconName } from "../icon/index.ts";

const icons: Readonly<Record<string, IconName>> = {
  "round-started": "bolt",
  "spin-started": "loop",
  drawn: "target",
  "grid-revealed": "el-reels",
  "win-rules-evaluated": "first",
  "grid-transformed": "down",
  "award-applied": "plus",
  "round-completed": "check",
};

/** The icon of a kind of recorded event. A kind that is not known has a plain one. */
export function eventIcon(kind: string): IconName {
  return (Object.hasOwn(icons, kind) ? icons[kind] : undefined) ?? "dash";
}
