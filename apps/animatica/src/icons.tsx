/** 16x16 UI icons copied verbatim from docs/plans/mockups/animatica-studio/4.html and layout.html. */
const ICON_PATHS = {
  undo: "M6 3L2.5 6.5 6 10M3 6.5h6a4 4 0 0 1 0 8H7",
  redo: "M10 3l3.5 3.5L10 10M13 6.5H7a4 4 0 0 0 0 8h2",
  list: "M2 4h12M2 8h12M2 12h12",
  back: "M10 3L5 8l5 5",
  play: "M4 2.5v11l9-5.5z",
  pause: "M4 3h3v10H4zM9 3h3v10H9z",
  eye: "M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8M8 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4",
  warn: "M8 2l6.5 12h-13zM8 6.5v3.5M8 12v.3",
  x: "M4 4l8 8M12 4l-8 8",
  scene: "M2 3h12v10H2zM2 11l4-4 3 3 2-2 3 3",
  landscape: "M2 4.5h12v7H2z",
  portrait: "M4.5 2h7v12h-7z",
  solo: "M2 5V2h3M11 2h3v3M14 11v3h-3M5 14H2v-3M8 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4",
  more: "M3.5 8a.6.6 0 1 0 .1 0M8 8a.6.6 0 1 0 .1 0M12.5 8a.6.6 0 1 0 .1 0",
  pen: "M11 2.5l2.5 2.5L6 12.5l-3 .5.5-3z",
  bin: "M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5",
  movement: "M2 11c2-7 4-7 6-3s4 4 6-3",
  effect: "M5 2v6M2 5h6M11 7v6M8 10h6M12 2v2M3 12v2",
  frames: "M2 3h12v10H2zM6 3v10M10 3v10",
  sequence: "M2 4h7M5 8h8M3 12h6",
  plus: "M8 3v10M3 8h10",
  flag: "M4 14V2h8l-2 3 2 3H4",
  bones:
    "M4 12L12 4M4 12m-2 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0M12 4m-2 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  pin: "M8 1.5a4.2 4.2 0 0 1 4.2 4.2c0 3-4.2 8.8-4.2 8.8S3.8 8.7 3.8 5.7A4.2 4.2 0 0 1 8 1.5zm0 2.5a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4",
  check: "M3 8.5l3.2 3.2L13 4.5",
  spark: "M8 2l1.6 4.4L14 8l-4.4 1.6L8 14l-1.6-4.4L2 8l4.4-1.6z",
} as const;

export type IconName = keyof typeof ICON_PATHS;

export function StudioIcon({
  name,
  className = "frame-icon",
}: {
  readonly name: IconName;
  readonly className?: string;
}) {
  const filled = name === "play" || name === "pause";
  const base = filled ? "frame-icon fill" : "frame-icon";
  const classes = className === "frame-icon" ? base : `${base} ${className}`;
  return (
    <svg className={classes} viewBox="0 0 16 16" aria-hidden="true">
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}
