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
  return (
    <svg
      className={filled ? `${className} fill` : className}
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}
