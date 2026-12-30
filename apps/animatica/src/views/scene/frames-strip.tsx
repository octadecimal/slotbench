import { useEffect, useRef } from "react";
import { useStudio } from "../../studio-context.tsx";

export function FramesStrip() {
  const studio = useStudio();
  const openFramesId = studio?.openFramesId ?? null;
  const clip =
    openFramesId !== null
      ? studio?.docState.motion?.clips.find(
          (c) => c.id === openFramesId && c.kind === "frames",
        )
      : undefined;
  const frames = clip?.kind === "frames" ? clip : undefined;
  const gridRef = useRef<HTMLDivElement | null>(null);

  const hasFrames = frames !== undefined;
  useEffect(() => {
    if (!studio || !hasFrames) return;
    let rafId = 0;
    let lastIdx: number | null = -1;
    const syncHighlight = () => {
      const idx = studio.getFramesFrameIndex();
      if (idx !== lastIdx) {
        lastIdx = idx;
        const grid = gridRef.current;
        if (grid) {
          const cells = grid.children;
          for (let i = 0; i < cells.length; i += 1) {
            cells[i]?.classList.toggle("on", idx !== null && i === idx);
          }
        }
      }
      rafId = requestAnimationFrame(syncHighlight);
    };
    rafId = requestAnimationFrame(syncHighlight);
    return () => {
      cancelAnimationFrame(rafId);
    };
  }, [hasFrames, studio]);

  if (!studio || !frames) return null;

  const sheetUrl = studio.thumbnailUrl(frames.sheet);
  const cols = Math.max(1, frames.columns);
  const rows = Math.max(1, Math.ceil(frames.count / cols));

  return (
    <div className="frames-strip">
      <div className="sh">
        <b>{frames.name}</b>
        <span>{frames.count.toString()} pictures, shown in order</span>
      </div>
      <div className="frs" ref={gridRef}>
        {Array.from({ length: frames.count }, (_, idx) => {
          const col = idx % cols;
          const row = Math.floor(idx / cols);
          return (
            <div
              key={idx}
              role="img"
              aria-label={`Picture ${(idx + 1).toString()}`}
            >
              {sheetUrl ? (
                <span className="frs-cell" aria-hidden="true">
                  <img
                    src={sheetUrl}
                    alt=""
                    style={{
                      width: `${(cols * 100).toString()}%`,
                      height: `${(rows * 100).toString()}%`,
                      left: `${(-col * 100).toString()}%`,
                      top: `${(-row * 100).toString()}%`,
                    }}
                  />
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
