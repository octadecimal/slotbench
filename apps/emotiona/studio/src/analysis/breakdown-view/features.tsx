import { Button } from "@slotbench/ui/button";
import type { ReactNode } from "react";
import type { AllocationFraction } from "../../round-contract/allocation-fraction";
import type { Breakdown } from "../breakdown";
import type { LinesDraft } from "../../model/lines-draft";
import { featureKey, featureRtp, modeColorAt, modePathLabel } from "./grouping";
import { approximate } from "../report";
import {
  DataRow,
  EmptyBreakdown,
  PanelFooter,
  Exact,
  Facts,
  PanelHeading,
  RowHead,
  RowName,
  RtpBar,
  Share,
  Stack,
  Swatch,
} from "./parts";

export function Features({
  report,
  draft,
  selectedFeature,
  coverage,
  onSelectFeature,
  payoutLabel,
  plannedRtp,
  showAll,
}: {
  report: Breakdown;
  draft: LinesDraft | undefined;
  selectedFeature: string | null;
  coverage: ReactNode;
  onSelectFeature: (id: string | null) => void;
  payoutLabel: string | undefined;
  plannedRtp: AllocationFraction | undefined;
  showAll: () => void;
}) {
  const { features, base } = featureRtp(report);
  const modes = [
    { label: "Base game", id: null, rtp: base, feature: undefined },
    ...report.features.map((feature) => ({
      label: modePathLabel(feature.path, draft),
      id: featureKey(feature),
      rtp: feature.rtp,
      feature,
    })),
  ];
  const activeIndex = Math.max(
    0,
    modes.findIndex(({ id }) => id === selectedFeature),
  );
  const max = modes.reduce(
    (largest, mode) => Math.max(largest, approximate(mode.rtp)),
    0,
  );
  const provisional =
    report.unexamined.numerator > 0n || report.missing.numerator > 0n;

  return (
    <>
      <Facts
        figures
        items={[
          {
            label: "Base game",
            value: <Exact value={base} unit=" pp" />,
            detail: (
              <>
                <Share part={base} total={report.creditedRtp} /> of RTP
              </>
            ),
          },
          {
            label: "Features",
            value: <Exact value={features} unit=" pp" />,
            detail: (
              <>
                <Share part={features} total={report.creditedRtp} /> of RTP
              </>
            ),
          },
          {
            label: "Total RTP",
            value: <Exact value={report.creditedRtp} />,
            detail: plannedRtp && (
              <>
                planned <Exact value={plannedRtp} />
              </>
            ),
          },
        ]}
      />
      <section
        className="breakdown-panel"
        data-tour="analyze-breakdown-features"
      >
        {report.features.length === 0 ? (
          <EmptyBreakdown
            showIcon
            title={
              provisional
                ? "No feature entries in examined rounds"
                : "No feature entries" +
                  (payoutLabel ? " at " + payoutLabel : "")
            }
            action={
              payoutLabel && (
                <Button type="button" variant="secondary" onClick={showAll}>
                  Show all payouts
                </Button>
              )
            }
          >
            {provisional
              ? "Feature figures cover examined rounds only."
              : payoutLabel
                ? "No retained round at this payout enters a feature."
                : "No round in this pool enters a feature. The base game pays all of its return."}
          </EmptyBreakdown>
        ) : (
          <>
            <PanelHeading
              title="RTP by mode"
              detail={modes[activeIndex]?.label + " underlined"}
            />
            <div className="breakdown-chart">
              <Stack
                selected={activeIndex}
                segments={modes.map((mode, index) => ({
                  label: mode.label,
                  weight: approximate(mode.rtp),
                  color: modeColorAt(index),
                }))}
              />
            </div>
            <div className="breakdown-rows breakdown-mode-rows">
              <RowHead
                labels={[
                  "Mode",
                  "Contribution",
                  "Entry rate",
                  "Visits per round",
                  "RTP points",
                ]}
              />
              {modes.map(({ label, id, rtp, feature }, index) => {
                const color = modeColorAt(index);
                const entry = feature ? (
                  <Exact value={feature.entryProbability} />
                ) : (
                  "Every round"
                );
                const visits = feature ? (
                  <Exact value={feature.visitsPerRound} unit="" />
                ) : (
                  "1"
                );
                return (
                  <DataRow
                    key={id ?? "base"}
                    selected={index === activeIndex}
                    onSelect={() => onSelectFeature(id)}
                  >
                    <RowName
                      title={label}
                      id={feature?.path.join(" › ") ?? "base"}
                      icon={<Swatch color={color} />}
                      detail={
                        <>
                          {entry}
                          {feature && " of rounds"} · {visits}{" "}
                          {feature ? "visits" : "visit"}
                        </>
                      }
                    />
                    <RtpBar value={rtp} max={max} color={color} />
                    <span>{entry}</span>
                    <span>{visits}</span>
                    <strong>
                      <Exact value={rtp} unit=" pp" />
                    </strong>
                  </DataRow>
                );
              })}
            </div>
          </>
        )}
        {report.features.map(
          ({ path, conversion }) =>
            conversion && (
              <Facts
                key={path.join("/")}
                items={[
                  ...conversion.stageProbability.map((share, stage) => ({
                    label: `Reaches stage ${stage + 1}`,
                    value: <Exact value={share} />,
                    detail: "of rounds",
                  })),
                  {
                    label: "Added spins",
                    value: (
                      <Exact value={conversion.spinsGrantedPerRound} unit="" />
                    ),
                    detail: "per round",
                  },
                ]}
              />
            ),
        )}
        <PanelFooter>
          <p>
            Entry rate counts each paid round once. Visits count every entry,
            and a retrigger extends the same visit.
          </p>
          {coverage}
        </PanelFooter>
      </section>
    </>
  );
}
