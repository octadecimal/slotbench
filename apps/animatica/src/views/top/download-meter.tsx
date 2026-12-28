// Demo data for the download meter before Slice 5 wires real sizes.
const DEMO_DOWNLOAD = {
  totalMb: "3.11",
  budgetMb: "4.00",
  animationKb: 91,
} as const;

export function DemoDownloadMeter() {
  const { totalMb, budgetMb, animationKb } = DEMO_DOWNLOAD;
  return (
    <button
      className="download-meter"
      type="button"
      aria-label={`Game download, ${totalMb} of ${budgetMb} megabytes. Show what it is made of`}
    >
      <span className="meter-detail">Download</span>
      <span className="download-bar" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <strong>{totalMb}</strong>
      <span className="meter-muted">of {budgetMb} MB</span>
      <span className="meter-muted meter-detail">
        · animation {animationKb.toString()} KB
      </span>
    </button>
  );
}
