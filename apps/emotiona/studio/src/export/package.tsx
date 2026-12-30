import { Button, buttonClassName } from "@slotbench/ui/button";
import { Panel, PanelBody, PanelHeader } from "@slotbench/ui/panel";
import { Skeleton } from "@slotbench/ui/skeleton";
import type { SavedGenerationRun } from "../runs/selection";
import { useDisplayFormatters } from "../preferences/format";
import { StrokeIcon } from "../stage-kit/icons";
import { StatusIcon } from "@slotbench/ui/status";
import { usePhoneLayout } from "../stage-kit/sticky-chrome";
import { emitTourEvent } from "../stage-kit/signals";
import {
  percentage,
  type PackageKind,
  type Readiness,
  type Supplements,
} from "./client";
import { JsonPreview, RoundFile } from "./round";
import type { VerdictRow } from "./verdict";

type PackageFile = {
  name: string;
  description: string;
  value: unknown;
  optional?: boolean;
  summary?: readonly (readonly [string, string | number])[];
  facts?: readonly (readonly [string, string | number])[];
  odds?: readonly (readonly [string, string | number])[];
  capabilities?: readonly string[];
};

function artworkFileCount(count: number) {
  return `${count} artwork ${count === 1 ? "file" : "files"}`;
}

export function packageFiles(
  run: SavedGenerationRun,
  review: Readiness,
  kind: PackageKind,
  options: Supplements,
) {
  const odds = {
    totalMass: review.retainedMass,
    hitRate: review.assignedHitRate,
    rtp: review.assignedRtp,
    roundCount: review.rounds.length,
  };
  const files: PackageFile[] = [
    {
      name: "definition.json",
      description: "Resolved definition",
      value: review.definition,
    },
    {
      name: "targets.json",
      description: "Frozen payout allocation, settings and checkpoint",
      value: review.targets,
    },
    {
      name: "pool.ndjson",
      description: "First five weighted records",
      value: review.samplePool,
    },
    {
      name: "events.ndjson",
      description: "Sample retained round",
      value: null,
    },
  ];
  if (options.mathReport)
    files.push({
      name: "math-report.json",
      optional: true,
      description: "Math report field summary",
      value: { odds, payoutWeights: review.payoutWeights },
    });
  if (options.replayEvidence)
    files.push({
      name: "replay-evidence.json",
      optional: true,
      description: "Replay evidence field summary",
      value: {
        roundCount: review.rounds.length,
        checkpointSha256: review.checkpointSha256,
      },
    });
  const includeVisualKit = options.visualKit && review.visualKitAvailable;
  if (includeVisualKit)
    files.push({
      name: "visual-kit.json",
      optional: true,
      description: `Visual kit field summary, with ${artworkFileCount(review.visualKitAssetCount)} under assets/`,
      value: { assetCount: review.visualKitAssetCount },
    });
  const eventCapabilities = review.requiredEventCapabilities;
  const manifest = {
    version:
      eventCapabilities === null
        ? null
        : includeVisualKit
          ? 9
          : review.retentionPolicy === "per-bucket"
            ? 8
            : eventCapabilities.length > 0
              ? 7
              : review.targets.diversityFits
                ? 6
                : review.distributionHash
                  ? 5
                  : review.maximumReturnPolicy
                    ? 4
                    : options.mathReport || options.replayEvidence
                      ? 3
                      : 2,
    ...(eventCapabilities?.length && {
      requiredEventCapabilities: eventCapabilities,
    }),
    kind,
    origin: {
      runId: run.id,
      revisionId: review.revision,
      inputDigest: run.inputDigest,
      resultDigest: run.resultDigest,
    },
    mathHash: review.mathHash,
    planHash: review.planHash,
    runHash: review.runHash,
    ...(review.distributionHash && {
      distributionHash: review.distributionHash,
    }),
    ...(review.wagerMode && { wager: review.wager.toString() }),
    odds,
    ...(review.maximumReturnPolicy && {
      maximumReturn: { policy: review.maximumReturnPolicy },
    }),
    seedShortfalls: kind === "development" ? review.developmentGaps : [],
    files: files.map(({ name }) => name),
  };
  files.unshift({
    name: "manifest.json",
    description: "Manifest field summary",
    value: manifest,
    summary: [
      ["Version", manifest.version?.toString() ?? "Pending verification"],
      ["Kind", kind === "verified" ? "Verified" : "Development"],
      ["Files", files.length + 1],
    ],
    facts: [
      ["Run", run.id.slice(0, 12)],
      ["Revision", review.revision?.slice(0, 12) ?? "Unsaved"],
      ["Math", review.mathHash.slice(0, 12)],
      ["Payout plan", review.planHash.slice(0, 12)],
      ["Run hash", review.runHash.slice(0, 12)],
    ],
    odds: [
      ["Weighted RTP", percentage(review.assignedRtp)],
      ["Hit rate", percentage(review.assignedHitRate)],
      ["Rounds", review.rounds.length.toLocaleString()],
      ["Seed shortfalls", manifest.seedShortfalls?.length || "None"],
    ],
    ...(eventCapabilities?.length ? { capabilities: eventCapabilities } : {}),
  });
  return files;
}

type FilePreviewProps = {
  file: PackageFile | undefined;
  run: SavedGenerationRun;
  owner: string;
  review: Readiness;
  onReplay: () => void;
};

function FilePreview({ file, run, owner, review, onReplay }: FilePreviewProps) {
  if (!file) return null;
  if (file.name !== "events.ndjson") return <JsonPreview value={file.value} />;
  return (
    <>
      <RoundFile run={run} owner={owner} review={review} />
      {review.rounds.length > 0 && (
        <Button type="button" variant="secondary" onClick={onReplay}>
          Step through →
        </Button>
      )}
    </>
  );
}

export function PackageFiles({
  files,
  onSelect,
  ...preview
}: FilePreviewProps & {
  files: readonly PackageFile[];
  onSelect: (name: string) => void;
}) {
  const phone = usePhoneLayout();
  const { file } = preview;
  return (
    <>
      <Panel className="studio-export-file-panel">
        <div className="studio-export-file-header">
          <h2 className="ui-heading">Package contents</h2>
          <span className="studio-export-file-description">What it holds</span>
          <span className="ui-label">{files.length} files</span>
        </div>
        <div
          role="group"
          aria-label="Package files"
          data-tour="export-package-files"
        >
          {files.map((item) => (
            <button
              key={item.name}
              type="button"
              className="ui-row studio-export-file-row"
              aria-pressed={item.name === file?.name}
              onClick={() => {
                onSelect(item.name);
                emitTourEvent({ type: "export:package-card" });
              }}
            >
              <StrokeIcon size={14} className="studio-export-file-icon">
                <path d="M7 3h7l4 4v14H7zM14 3v4h4" />
              </StrokeIcon>
              <strong>{item.name}</strong>
              <span className="studio-export-file-description">
                {item.description}
              </span>
              <span className="ui-label studio-export-file-inclusion">
                {item.optional ? "Optional" : "Always"}
              </span>
              <span className="studio-export-file-arrow" aria-hidden="true">
                ›
              </span>
            </button>
          ))}
        </div>
      </Panel>
      {file && !phone && (
        <Panel className="studio-export-file-preview">
          <PanelHeader>
            <h3 className="ui-heading">{file.name}</h3>
            <span className="ui-label">Preview</span>
          </PanelHeader>
          <PanelBody>
            <FilePreview {...preview} />
          </PanelBody>
        </Panel>
      )}
    </>
  );
}

export function PackageFileInspector({ ...preview }: FilePreviewProps) {
  const phone = usePhoneLayout();
  const { formatPayout } = useDisplayFormatters();
  const { file, review } = preview;
  if (!file) return null;
  const first = review.rounds[0];
  const facts: PackageFile["facts"] =
    file.name === "events.ndjson"
      ? [
          ["Rounds in this file", review.rounds.length.toLocaleString()],
          ...(first
            ? [
                [
                  "Sample shown",
                  `#${String(first.ordinal).padStart(5, "0")} · ${formatPayout(BigInt(first.payout))}`,
                ] as const,
              ]
            : []),
        ]
      : file.facts;
  return (
    <div className="studio-export-inspector">
      <div>
        <h2 className="ui-heading">{file.name}</h2>
        <p className="ui-label">
          {file.description} · {file.optional ? "optional" : "always included"}
        </p>
      </div>
      {file.summary && <FileFacts facts={file.summary} summary />}
      {facts && <FileFacts facts={facts} />}
      {file.odds && (
        <div>
          <h3 className="ui-eyebrow">Odds</h3>
          <FileFacts facts={file.odds} />
        </div>
      )}
      {file.capabilities && (
        <div>
          <h3 className="ui-eyebrow">Event types a reader must support</h3>
          <p>{file.capabilities.join(", ")}</p>
        </div>
      )}
      {phone && <FilePreview {...preview} />}
    </div>
  );
}

function FileFacts({
  facts,
  summary = false,
}: {
  facts: NonNullable<PackageFile["facts"]>;
  summary?: boolean;
}) {
  return (
    <dl
      className={
        summary ? "studio-export-event-facts" : "studio-export-file-facts"
      }
    >
      {facts.map(([label, value]) => (
        <div key={label} className={summary ? "ui-well" : undefined}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function PackageStatus({
  review,
  kind,
  pending,
  save,
  onReadiness,
  onGenerate,
}: {
  review: Readiness;
  kind: PackageKind;
  pending: boolean;
  /** What the verdict's save row reports, so both say the same thing. */
  save: VerdictRow | undefined;
  onReadiness: () => void;
  onGenerate: () => void;
}) {
  const reason = review.blocked.development;
  const development = review.blocked.verified !== null;
  const done = save?.tone === "passed";
  const waiting = save && !done && !pending;
  const mark = pending
    ? null
    : reason
      ? "failed"
      : save
        ? save.tone
        : development
          ? "attention"
          : "passed";
  const title = pending
    ? "Verifying package…"
    : reason
      ? "Both package types are blocked"
      : save
        ? save.title
        : development
          ? "Development only"
          : "All required checks passed";
  const details = pending
    ? "The server is checking the serialized package."
    : (reason ??
      save?.detail ??
      (development
        ? "The manifest discloses any distinct-seed shortfall."
        : `The server verifies and reopens the ${kind === "verified" ? "Verified" : "Development"} archive before download.`));
  return (
    <Panel className="studio-export-package-status">
      <div
        role={reason || save?.tone === "failed" ? "alert" : "status"}
        className="studio-export-package-status-message"
      >
        {mark && <StatusIcon status={mark} />}
        <div>
          <h2 className="ui-heading">{title}</h2>
          <p>{details}</p>
        </div>
      </div>
      {pending && (
        <Skeleton
          rows={2}
          showIcon={false}
          className="studio-export-package-skeleton"
        />
      )}
      {!pending &&
        (reason || waiting ? (
          <Button type="button" variant="secondary" onClick={onReadiness}>
            Open Readiness
          </Button>
        ) : done ? (
          <a
            className={buttonClassName({ variant: "secondary" })}
            href="/verify"
            target="_blank"
            rel="noopener noreferrer"
          >
            Offline verifier
          </a>
        ) : (
          development && (
            <Button type="button" variant="secondary" onClick={onGenerate}>
              Review missing seeds →
            </Button>
          )
        ))}
    </Panel>
  );
}
