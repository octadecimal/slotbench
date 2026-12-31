import { Status } from "@slotbench/ui/status";
import { Chip } from "@slotbench/ui/chip";
import { Panel, panelClassName } from "@slotbench/ui/panel";
import { Button } from "@slotbench/ui/button";
import { useState } from "react";
import {
  getArchiveDimensions,
  getArchiveLayout,
  type PayoutTableEntry,
  type PoolStats,
  type VerifiedArchive,
} from "@emotiona/consumer";
import {
  formatRoundCount,
  formatShareFraction,
  formatSharePercentExact,
  formatWagerMultiplier,
} from "./format";
import {
  PAYOUT_BANDS,
  payoutBand,
  payoutBandLabel,
  PayoutSwatch,
} from "./payout-bands";
import {
  DetailRow,
  Fact,
  SectionInspector,
  SectionSheet,
  useSectionChrome,
  useSectionSheet,
} from "./section-chrome";
import {
  ChevronRightIcon,
  FileIcon,
  ImageIcon,
  PlayIcon,
} from "./verifier-icons";
import { VisualKitCard } from "./visual-kit";

type PoolTab = "Payout" | "Archive" | "Visual kit";
const count = (n: number) => n.toLocaleString("en-US");

function ArchiveDetails({
  archive,
  stats,
}: {
  readonly archive: VerifiedArchive;
  readonly stats: PoolStats;
}) {
  const { reels, rows } = getArchiveDimensions(archive);
  const layout = getArchiveLayout(archive);
  const run = archive.kind === "run-package" ? archive : null;
  const maximum = run?.maximumReturn;
  return (
    <>
      <div>
        <h3 className="ui-heading">
          {run
            ? run.packageKind === "development"
              ? "Development run package"
              : "Verified run package"
            : "v1 illustrative"}
        </h3>
        <div className="ui-label">Archive v{archive.version}</div>
      </div>
      <dl className="verifier-insp-facts">
        <Fact label="Grid">
          {reels} × {rows}
        </Fact>
        {layout &&
          (layout.heights.some((height) => height !== rows) ||
            layout.inactive.length > 0) && (
            <Fact label="Reel heights">
              {layout.heights.join(", ")}
              {layout.inactive.length
                ? " · " + layout.inactive.length + " masked"
                : ""}
            </Fact>
          )}
        <Fact label="Evaluator">
          {archive.kind === "v1-illustrative"
            ? "v" + archive.snapshot.evaluatorVersion + " (classic)"
            : "v" + archive.math.evaluatorVersion + " · " + archive.math.tag}
        </Fact>
        {run && (
          <>
            <Fact label="Retention policy">{run.settings.retentionPolicy}</Fact>
            <div className="verifier-stacked-fact">
              <dt className="ui-label">Origin run</dt>
              <dd className="ui-mono">{run.origin.runId}</dd>
            </div>
            {run.origin.revisionId !== null && (
              <Fact label="Revision ID">{run.origin.revisionId}</Fact>
            )}
            <div className="verifier-stacked-fact">
              <dt className="ui-label">Supplements</dt>
              <dd className="ui-mono">
                {[
                  run.supplements.mathReport && "math-report.json",
                  run.supplements.replayEvidence && "replay-evidence.json",
                  run.visualKit &&
                    "visual-kit.json (" +
                      run.visualKit.assets.size +
                      " assets)",
                ]
                  .filter(Boolean)
                  .join("\n") || "None"}
              </dd>
            </div>
            <div className="verifier-stacked-fact">
              <dt className="ui-label">Required event capabilities</dt>
              <dd className="verifier-wrap">
                {run.requiredEventCapabilities.length
                  ? run.requiredEventCapabilities.map((capability) => (
                      <Chip key={capability}>{capability}</Chip>
                    ))
                  : "Core lines (no extended capabilities)"}
              </dd>
            </div>
          </>
        )}
      </dl>
      <div>
        <h4 className="ui-eyebrow">
          {maximum ? "Maximum return" : "Coverage"}
        </h4>
        <dl className="verifier-insp-facts">
          {maximum ? (
            <>
              <Fact label="Policy">{maximum.policy.kind}</Fact>
              <Fact label="At or above the limit">
                {maximum.atOrAboveLimit}
              </Fact>
              <Fact label="Over, clipped, excluded">
                {maximum.overLimit} · {maximum.clipped} · {maximum.excluded}
              </Fact>
              <Fact label="Raw and credited maximum">
                {[maximum.rawMaximum, maximum.creditedMaximum]
                  .map((value) =>
                    value === null ? "—" : formatWagerMultiplier(value),
                  )
                  .join(" · ")}
              </Fact>
            </>
          ) : (
            <>
              <Fact label="Cap hit rate">
                {formatSharePercentExact(stats.capHitRate, 2)}
              </Fact>
              <Fact label="Feature entry rate">
                {formatSharePercentExact(stats.featureEntryRate, 2)}
              </Fact>
            </>
          )}
          {run && (
            <Fact label="Seed shortfalls">
              {run.seedShortfalls.length || "None"}
            </Fact>
          )}
        </dl>
      </div>
      {run?.seedShortfalls.length === 0 && (
        <p className="ui-label">
          All configured diversity and seed targets were met.
        </p>
      )}
    </>
  );
}

function StatsVitals({ stats }: { readonly stats: PoolStats }) {
  const metrics = [
    [
      "Exact RTP",
      formatSharePercentExact(stats.rtp),
      formatShareFraction(stats.rtp),
    ],
    [
      "Exact hit rate",
      formatSharePercentExact(stats.hitRate),
      formatShareFraction(stats.hitRate),
    ],
    [
      "Volatility index (1.96σ)",
      stats.volatilityIndex.toFixed(3),
      "SD " +
        stats.standardDeviation.toFixed(3) +
        " · CV " +
        stats.coefficientOfVariation.toFixed(3),
    ],
    [
      "Largest payout",
      formatWagerMultiplier(stats.maxPayout),
      formatRoundCount(stats.roundCount) +
        " · " +
        count(stats.eventCount) +
        " events",
    ],
  ];
  return (
    <dl
      className={panelClassName({ className: "verifier-pool-vitals" })}
      aria-label="Exact pool math"
    >
      {metrics.map(([label, value, detail], index) => (
        <div key={label}>
          <dt className="ui-label">{label}</dt>
          <dd className="ui-figure">{value}</dd>
          <dd
            className={index < 2 ? "ui-label ui-mono" : "ui-label"}
            title={
              index < 2
                ? formatShareFraction(
                    index === 0 ? stats.rtp : stats.hitRate,
                    Infinity,
                  )
                : undefined
            }
          >
            {detail}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function PoolBands({ stats }: { readonly stats: PoolStats }) {
  return (
    <Panel className="verifier-pool-bands">
      <div className="verifier-vrow">
        <h2 className="ui-heading">Payout bands</h2>
        <span className="ui-label verifier-desktop-only">
          probability and rounds
        </span>
      </div>
      <div className="ui-stack" aria-hidden="true">
        {stats.payoutBands
          .filter((band) => band.probabilityNumber > 0)
          .map((band) => (
            <span
              key={band.id}
              style={{
                width: band.probabilityNumber * 100 + "%",
                background: PAYOUT_BANDS[band.id].color,
              }}
            />
          ))}
      </div>
      <div className="verifier-band-items">
        {stats.payoutBands.map((band) => (
          <div key={band.id} className="verifier-band-item">
            <span className="verifier-band-name">
              <PayoutSwatch band={band.id} />
              {payoutBandLabel(band.id, stats.wager)}
            </span>
            <strong>{formatSharePercentExact(band.probability, 2)}</strong>
            <span className="ui-label">
              {formatRoundCount(band.roundCount)}
            </span>
          </div>
        ))}
      </div>
    </Panel>
  );
}

export function PoolPanel({
  archive,
  stats,
  onInspectRound,
}: {
  readonly archive: VerifiedArchive;
  readonly stats: PoolStats;
  readonly onInspectRound: (index: number) => void;
}) {
  const chrome = useSectionChrome();
  const phone = chrome?.isPhone ?? false;
  const sheet = useSectionSheet<PoolTab>();
  const [tab, setTab] = useState<PoolTab>("Archive");
  const [selected, setSelected] = useState<PayoutTableEntry | null>(null);
  const kit = archive.kind === "run-package" ? archive.visualKit : undefined;
  const shortfalls =
    archive.kind === "run-package" ? archive.seedShortfalls : [];
  const tabs: readonly PoolTab[] = kit
    ? ["Payout", "Archive", "Visual kit"]
    : ["Payout", "Archive"];

  function select(
    next: PoolTab,
    trigger: HTMLButtonElement,
    entry?: PayoutTableEntry,
  ) {
    if (entry) setSelected(entry);
    setTab(next);
    if (phone) sheet.open(next, trigger);
    else chrome?.openInspector();
  }

  function renderDetails(view: PoolTab) {
    if (view === "Visual kit") return <VisualKitCard />;
    if (view === "Archive")
      return <ArchiveDetails archive={archive} stats={stats} />;
    if (!selected)
      return (
        <p className="ui-label">
          Select a payout to see its share and replay a round.
        </p>
      );
    const payout = formatWagerMultiplier(selected.payout);
    const band = payoutBand(selected.payout, stats.wager);
    const index =
      archive.kind === "v1-illustrative"
        ? archive.pool.findIndex(
            (round) => round.grossReturn === selected.payout,
          )
        : archive.pool.findIndex((round) => round.payout === selected.payout);
    const label =
      archive.kind === "v1-illustrative"
        ? archive.pool[index]?.roundId
        : "#" + archive.pool[index]?.ordinal;
    return (
      <>
        <div>
          <div className="ui-label">Payout</div>
          <div className="ui-figure">{payout}</div>
          <div className="verifier-vrow ui-label">
            <PayoutSwatch band={band} />
            In the {payoutBandLabel(band, stats.wager)} band
          </div>
        </div>
        <dl className="verifier-insp-facts">
          <Fact label="Probability">
            {formatSharePercentExact(selected.probability)}
          </Fact>
          <Fact label="Exact share">
            <code className="ui-mono">
              {formatShareFraction(selected.probability, Infinity)}
            </code>
          </Fact>
          <Fact label="Rounds in the pool">
            {count(selected.roundCount)} of {count(stats.roundCount)}
          </Fact>
        </dl>
        {index >= 0 && (
          <>
            <Button
              type="button"
              variant="secondary"
              className="verifier-insp-action"
              onClick={() => onInspectRound(index)}
            >
              <PlayIcon /> Replay round {label}
            </Button>
            <p className="ui-label">The first round that pays {payout}.</p>
          </>
        )}
      </>
    );
  }

  return (
    <div className="verifier-section-stack verifier-pool">
      {shortfalls.length > 0 && (
        <Panel className="verifier-shortfalls">
          <div className="verifier-panel-head verifier-list-head">
            <h2 className="ui-heading">Seed shortfalls</h2>
            <span className="ui-label">why this is a development package</span>
          </div>
          {shortfalls.map((item, index) => (
            <div className="verifier-vrow verifier-shortfall" key={index}>
              <Status status="attention" />
              <strong>
                {formatWagerMultiplier(item.lower)}
                {item.lower !== item.upper &&
                  "–" + formatWagerMultiplier(item.upper)}
              </strong>
              <span className="ui-label">
                {item.scope === "exact" ? "exact payout" : item.scope}
              </span>
              <span className="verifier-spacer" />
              <span className="ui-label">Required</span>
              <strong>{item.required.toString()}</strong>
              <span className="ui-label">Actual</span>
              <strong>{item.actual.toString()}</strong>
            </div>
          ))}
        </Panel>
      )}
      <StatsVitals stats={stats} />
      <PoolBands stats={stats} />
      <Panel className="verifier-payouts">
        <div className="verifier-panel-head verifier-list-head">
          <h2 className="ui-heading">Payouts</h2>
          <span className="ui-label">
            {count(stats.payoutTable.length)} exact payouts
          </span>
        </div>
        {phone ? (
          stats.payoutTable.map((entry) => (
            <button
              key={entry.payout.toString()}
              type="button"
              className="verifier-detail-row"
              aria-current={
                sheet.view === "Payout" && selected === entry ? true : undefined
              }
              onClick={(event) => select("Payout", event.currentTarget, entry)}
            >
              <PayoutSwatch band={payoutBand(entry.payout, stats.wager)} />
              <span className="verifier-detail-label">
                <strong>{formatWagerMultiplier(entry.payout)}</strong>
                <span className="ui-label">
                  {formatRoundCount(entry.roundCount)} ·{" "}
                  <code>{formatShareFraction(entry.probability)}</code>
                </span>
              </span>
              <strong>{formatSharePercentExact(entry.probability)}</strong>
              <ChevronRightIcon className="verifier-row-chevron" />
            </button>
          ))
        ) : (
          <table className="ui-table verifier-payout-table">
            <thead>
              <tr>
                <th>Payout</th>
                <th className="ui-number">Probability</th>
                <th className="ui-number">Exact share</th>
                <th className="ui-number">Rounds</th>
                <th>
                  <span className="sr-only">Details</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {stats.payoutTable.map((entry) => (
                <tr
                  key={entry.payout.toString()}
                  aria-selected={selected === entry && tab === "Payout"}
                >
                  <td>
                    <button
                      type="button"
                      className="verifier-payout-select"
                      onClick={(event) =>
                        select("Payout", event.currentTarget, entry)
                      }
                    >
                      <PayoutSwatch
                        band={payoutBand(entry.payout, stats.wager)}
                      />
                      {formatWagerMultiplier(entry.payout)}
                    </button>
                  </td>
                  <td className="ui-number">
                    {formatSharePercentExact(entry.probability)}
                  </td>
                  <td
                    className="ui-number ui-mono"
                    title={formatShareFraction(entry.probability, Infinity)}
                  >
                    {formatShareFraction(entry.probability)}
                  </td>
                  <td className="ui-number">{count(entry.roundCount)}</td>
                  <td>
                    <ChevronRightIcon className="verifier-row-chevron" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
      {phone && (
        <div className={panelClassName({ className: "verifier-pool-details" })}>
          <DetailRow
            title="Archive details"
            subtitle={
              archive.kind === "v1-illustrative"
                ? "v1 illustrative"
                : (archive.packageKind === "development"
                    ? "Development run package"
                    : "Verified run package") +
                  (shortfalls.length
                    ? " · " + shortfalls.length + " shortfalls"
                    : " · no shortfalls")
            }
            icon={<FileIcon />}
            onClick={(button) => select("Archive", button)}
          />
          {kit && (
            <DetailRow
              title="Visual kit"
              subtitle={
                kit.manifest.themeKit.presetId +
                " theme · " +
                kit.assets.size +
                " assets"
              }
              icon={<ImageIcon />}
              onClick={(button) => select("Visual kit", button)}
            />
          )}
        </div>
      )}
      <SectionInspector tabs={tabs} active={tab} onChange={setTab}>
        {renderDetails(tab)}
      </SectionInspector>
      {phone && sheet.view && (
        <SectionSheet label={sheet.view} onClose={sheet.close}>
          {renderDetails(sheet.view)}
        </SectionSheet>
      )}
    </div>
  );
}
