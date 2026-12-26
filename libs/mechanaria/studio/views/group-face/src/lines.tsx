import { useCallback, useLayoutEffect, useRef, useState } from "react";

export interface Line {
  /** The `data-port` of the box it leaves to the right, and of the one it reaches. */
  readonly from: string;
  readonly to: string;
  readonly selected: boolean;
}

interface Drawn extends Line {
  readonly start: readonly [number, number];
  readonly end: readonly [number, number];
}

/** Each line from the middle of one box's right side to the other's left side. */
function measure(frame: HTMLElement, lines: readonly Line[]): Drawn[] {
  const boxes = new Map(
    [...frame.querySelectorAll<HTMLElement>("[data-port]")].map((box) => [
      box.dataset["port"],
      box.getBoundingClientRect(),
    ]),
  );
  const area = frame.getBoundingClientRect();
  // The SVG starts inside the frame's border.
  const left = area.left + frame.clientLeft;
  const top = area.top + frame.clientTop;
  return lines.flatMap((line) => {
    const from = boxes.get(line.from);
    const to = boxes.get(line.to);
    if (!from?.height || !to?.height) return [];
    return [
      {
        ...line,
        start: [from.right - left, from.top + from.height / 2 - top],
        end: [to.left - left, to.top + to.height / 2 - top],
      },
    ];
  });
}

function curve({ start: [x1, y1], end: [x2, y2] }: Drawn): string {
  const bend = Math.max(14, (x2 - x1) / 2);
  return `M${x1},${y1} C${x1 + bend},${y1} ${x2 - bend},${y2} ${x2},${y2}`;
}

/**
 * The lines lie inside the frame, so they scroll with its boxes. They are measured again
 * when the board is drawn, when a box or a card changes its size and when a font arrives.
 */
export function Lines({
  frame,
  lines,
}: {
  readonly frame: HTMLDivElement | null;
  readonly lines: readonly Line[];
}) {
  const [drawn, setDrawn] = useState<readonly Drawn[]>([]);
  // What can move the end of a line by changing its size.
  const [boxes, setBoxes] = useState<readonly Element[]>([]);
  const latest = useRef(lines);

  const draw = useCallback(() => {
    if (!frame) return;
    const next = measure(frame, latest.current);
    setDrawn((now) =>
      JSON.stringify(now) === JSON.stringify(next) ? now : next,
    );
  }, [frame]);

  useLayoutEffect(() => {
    latest.current = lines;
    if (!frame) return;
    draw();
    const found = [
      ...frame.querySelectorAll("[data-port], .ui-group-face-card"),
    ];
    setBoxes((now) =>
      now.length === found.length && now.every((box, at) => box === found[at])
        ? now
        : found,
    );
  });

  useLayoutEffect(() => {
    if (!frame) return;
    const sizes = new ResizeObserver(draw);
    sizes.observe(frame);
    for (const box of boxes) sizes.observe(box);
    void document.fonts.ready.then(draw);
    document.fonts.addEventListener("loadingdone", draw);
    return () => {
      sizes.disconnect();
      document.fonts.removeEventListener("loadingdone", draw);
    };
  }, [frame, boxes, draw]);

  // The lines of the selection are drawn last, so that they lie on the others.
  const layered = drawn.toSorted(
    (one, other) => Number(one.selected) - Number(other.selected),
  );

  return (
    <svg className="ui-group-face-lines" aria-hidden="true">
      {layered.map((line) => (
        <g
          key={`${line.from} ${line.to}`}
          data-selected={line.selected || undefined}
        >
          <path d={curve(line)} data-from={line.from} data-to={line.to} />
          {line.selected && (
            <>
              <circle cx={line.start[0]} cy={line.start[1]} r="2.5" />
              <circle cx={line.end[0]} cy={line.end[1]} r="2.5" />
            </>
          )}
        </g>
      ))}
    </svg>
  );
}
