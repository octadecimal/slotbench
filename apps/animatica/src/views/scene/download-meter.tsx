import { StudioIcon } from "../../icons.tsx";
import { useStudio } from "../../studio-context.tsx";
import { barSegments, formatKb, formatMb } from "./format-sizes.ts";

export function DownloadMeter() {
  const studio = useStudio();
  if (!studio) return null;

  const { sizes } = studio.docState;
  const { artPct, clientPct, aniPct } = barSegments(sizes);
  const isOver = sizes.overBudgetBytes > 0;
  const budgetText = formatMb(sizes.budgetBytes);

  const totalLabel =
    sizes.totalBytes === "not-known"
      ? `at least ${formatMb(sizes.knownTotalBytes)}`
      : formatMb(sizes.totalBytes);

  const animationLabel =
    sizes.animationBytes === "not-known"
      ? "not known"
      : formatKb(sizes.animationBytes);

  const ariaLabel =
    sizes.totalBytes === "not-known"
      ? `Game download, at least ${formatMb(sizes.knownTotalBytes)} of ${budgetText} megabytes. Show what it is made of`
      : `Game download, ${formatMb(sizes.totalBytes)} of ${budgetText} megabytes. Show what it is made of`;

  return (
    <button
      type="button"
      className={isOver ? "meter over" : "meter"}
      aria-label={ariaLabel}
      onClick={studio.scrollToDownload}
    >
      <span className="w">Download</span>{" "}
      <span className="bar" aria-hidden="true">
        <i className="b-art" style={{ width: `${artPct.toFixed(2)}%` }} />
        <i className="b-ply" style={{ width: `${clientPct.toFixed(2)}%` }} />
        <i className="b-ani" style={{ width: `${aniPct.toFixed(2)}%` }} />
      </span>{" "}
      {isOver ? <StudioIcon name="warn" className="ic" /> : null}
      <b>{totalLabel}</b>{" "}
      <span className="meter-muted">
        of {budgetText} MB{" "}
        <span className="w">· animation {animationLabel}</span>
      </span>
    </button>
  );
}
