import {
  MAX_RECORD,
  MAX_RECORD_V8,
  VISUAL_KIT_ARCHIVE_VERSION,
  type CheckStatus,
  type PoolStats,
  type VerificationReport,
  type VerificationResult,
  type VerificationStageName,
  type VerifiedArchive,
} from "@emotiona/consumer";
import {
  STAGE_LABELS,
  STAGE_ORDER,
  formatBytes,
  formatSharePercentExact,
} from "./format";

export type CheckStageId = VerificationStageName | "visual-kit";
export type UiStatusValue = "passed" | "attention" | "failed" | "skipped";
export type CheckStatusLabel =
  "Passed" | "Failed" | "Not run" | "Not applicable";

export interface CheckRow {
  readonly id: CheckStageId;
  readonly label: string;
  readonly status: CheckStatus;
  readonly uiStatus: UiStatusValue;
  readonly statusLabel: CheckStatusLabel;
  readonly notRun: boolean;
  readonly message: string;
}

export interface VerdictInfo {
  readonly tone: "verified" | "development" | "illustrative" | "failed";
  readonly uiStatus: UiStatusValue;
  readonly chipLabel: string;
  readonly title: string;
  readonly subtitle: string;
  readonly announcement: string;
}

export interface HashRow {
  readonly key: string;
  readonly label: string;
  readonly value: string;
}

export interface CheckFact {
  readonly label: string;
  readonly value: string;
  readonly title?: string;
}

// The names Export uses for the same values, so both sides can be compared.
const IDENTITY_NAMES = {
  mathHash: "Math",
  planHash: "Payout plan",
  runHash: "Run hash",
  distributionHash: "Distribution",
  checkpointSha256: "Checkpoint",
} as const;

function nameIdentities(message: string): string {
  return message.replaceAll(
    /\b(?:mathHash|planHash|runHash|distributionHash|checkpointSha256)\b/gu,
    (key) => IDENTITY_NAMES[key as keyof typeof IDENTITY_NAMES],
  );
}

export function mapCheckStatus(status: CheckStatus): UiStatusValue {
  switch (status) {
    case "pass":
      return "passed";
    case "fail":
      return "failed";
    case "skipped":
      return "skipped";
  }
}

function isUnreachedMessage(message: string): boolean {
  return message === "not reached" || message === "pending";
}

function formatByteLimit(bytes: number): string {
  if (bytes % (1024 * 1024) === 0) {
    return `${bytes / (1024 * 1024)} MiB`;
  }
  if (bytes % 1024 === 0) {
    return `${bytes / 1024} KiB`;
  }
  return formatBytes(bytes);
}

export function checkStatusLabel(
  status: CheckStatus,
  notRun: boolean,
): CheckStatusLabel {
  switch (status) {
    case "pass":
      return "Passed";
    case "fail":
      return "Failed";
    case "skipped":
      return notRun ? "Not run" : "Not applicable";
  }
}

export function getVerdict(result: VerificationResult): VerdictInfo {
  if (!result.ok) {
    const trimmed = nameIdentities(result.error.message).replace(/\.+$/u, "");
    const detail = `${STAGE_LABELS[result.error.stage]}: ${trimmed}`;
    return {
      tone: "failed",
      uiStatus: "failed",
      chipLabel: "Failed",
      title: "Verification failed",
      subtitle: `${detail}. Do not rely on this archive.`,
      announcement: `Verification failed. ${detail}. Do not rely on this archive.`,
    };
  }
  const archive = result.archive;
  if (archive.kind === "v1-illustrative") {
    return {
      tone: "illustrative",
      uiStatus: "passed",
      chipLabel: "Illustrative v1",
      title: "Illustrative v1 archive passed",
      subtitle:
        "All v1 USTAR framing, digests, canonical JSON, pool weights, and event ledgers passed offline checks.",
      announcement: "Illustrative v1 archive passed all offline checks.",
    };
  }
  if (archive.kind === "round-counter-package") {
    return {
      tone: "verified",
      uiStatus: "passed",
      chipLabel: "Verified v10",
      title: "State-conditioned v10 archive verified",
      subtitle:
        "All USTAR framing, digests, exact stationary Markov weights, group coverage, and v2 stateful ledgers passed offline checks.",
      announcement: "State-conditioned v10 archive passed all offline checks.",
    };
  }
  if (archive.packageKind === "development") {
    const count = archive.seedShortfalls.length;
    const plural = count === 1 ? "" : "s";
    return {
      tone: "development",
      uiStatus: "attention",
      chipLabel: "Development",
      title: "Development archive — shortfalls disclosed",
      subtitle: `Archive v${archive.version} passed all cryptographic checks with ${count} disclosed seed shortfall${plural}.`,
      announcement: `Development archive passed offline checks with ${count} disclosed seed shortfall${plural}.`,
    };
  }
  return {
    tone: "verified",
    uiStatus: "passed",
    chipLabel: "Verified",
    title: "Every offline check passed",
    subtitle:
      "This archive is intact and its math, identities and rounds agree with each other.",
    announcement: "Every offline check passed. Archive verified.",
  };
}

/** Every stage, plus the visual kit for the archive version that carries one. */
export function listChecks({
  ok,
  archiveVersion,
  checks,
}: VerificationReport): readonly CheckRow[] {
  let earlierFailed = false;
  let beforeSupplementsFailed = false;
  const rows: CheckRow[] = STAGE_ORDER.map((stage) => {
    if (stage === "supplements") {
      beforeSupplementsFailed = earlierFailed;
    }
    const item = checks[stage];
    const notRun =
      item.status === "skipped" &&
      !ok &&
      (earlierFailed || isUnreachedMessage(item.message));
    if (item.status === "fail") {
      earlierFailed = true;
    }
    return {
      id: stage,
      label: STAGE_LABELS[stage],
      status: item.status,
      uiStatus: mapCheckStatus(item.status),
      statusLabel: checkStatusLabel(item.status, notRun),
      notRun,
      message: nameIdentities(item.message),
    };
  });
  const kit = checks["visual-kit"];
  if (kit || archiveVersion === VISUAL_KIT_ARCHIVE_VERSION) {
    const status: CheckStatus = kit?.status ?? "skipped";
    const message =
      kit?.status === "pass"
        ? `${kit.message}. Artwork bytes match their SHA-256 IDs.`
        : (kit?.message ?? "not reached");
    const supplementsFailed = checks.supplements.status === "fail";
    const notRun =
      status === "skipped" &&
      !ok &&
      (beforeSupplementsFailed ||
        supplementsFailed ||
        isUnreachedMessage(message));
    rows.push({
      id: "visual-kit",
      label: "Visual Kit",
      status,
      uiStatus: mapCheckStatus(status),
      statusLabel: checkStatusLabel(status, notRun),
      notRun,
      message,
    });
  }
  return rows;
}

export function defaultSelectedCheck(
  checks: readonly CheckRow[],
  ok: boolean,
): CheckStageId {
  if (!ok) {
    return checks.find((row) => row.status === "fail")?.id ?? "container";
  }
  return checks.find((row) => row.id === "eventLedger")?.id ?? "container";
}

export function summarizeChecks(
  checks: readonly CheckRow[],
  ok: boolean,
): string {
  let passed = 0;
  let failed = 0;
  let notRun = 0;
  let notApplicable = 0;
  for (const row of checks) {
    if (row.status === "pass") passed += 1;
    else if (row.status === "fail") failed += 1;
    else if (row.notRun) notRun += 1;
    else notApplicable += 1;
  }
  if (!ok) {
    const parts: string[] = [];
    if (failed > 0) parts.push(`${failed} failed`);
    if (notRun > 0) parts.push(`${notRun} not run`);
    if (notApplicable > 0) parts.push(`${notApplicable} not applicable`);
    return parts.join(" · ");
  }
  const parts = [`${passed} passed`];
  if (notApplicable > 0) parts.push(`${notApplicable} not applicable`);
  return parts.join(" · ");
}

export function extractHashes(archive: VerifiedArchive): readonly HashRow[] {
  if (archive.kind === "v1-illustrative") {
    return [
      { key: "runId", label: "runId", value: archive.provenance.runId },
      {
        key: "snapshotId",
        label: "snapshotId",
        value: archive.provenance.snapshotId,
      },
      {
        key: "definitionId",
        label: "definitionId",
        value: archive.provenance.definitionId,
      },
    ];
  }
  if (archive.kind === "round-counter-package") {
    return [
      {
        key: "mathHash",
        label: IDENTITY_NAMES.mathHash,
        value: archive.mathHash,
      },
      {
        key: "packageHash",
        label: "Package",
        value: archive.packageHash,
      },
    ];
  }
  const rows: HashRow[] = [
    {
      key: "mathHash",
      label: IDENTITY_NAMES.mathHash,
      value: archive.mathHash,
    },
    {
      key: "planHash",
      label: IDENTITY_NAMES.planHash,
      value: archive.planHash,
    },
    { key: "runHash", label: IDENTITY_NAMES.runHash, value: archive.runHash },
  ];
  if (archive.distributionHash !== undefined) {
    rows.push({
      key: "distributionHash",
      label: IDENTITY_NAMES.distributionHash,
      value: archive.distributionHash,
    });
  }
  if (archive.supplements.replayEvidence) {
    rows.push({
      key: "checkpointSha256",
      label: IDENTITY_NAMES.checkpointSha256,
      value: archive.checkpointSha256,
    });
  }
  return rows;
}

export function formatShortHash(value: string): string {
  if (value.length <= 20) return value;
  return `${value.slice(0, 12)}…${value.slice(-4)}`;
}

export function buildCheckFacts(
  check: CheckRow,
  result: VerificationResult,
  byteLength: number,
  stats: PoolStats | null,
): readonly CheckFact[] {
  if (!result.ok) {
    const facts: CheckFact[] = [
      { label: "Stage", value: check.label },
      { label: "Result", value: check.statusLabel },
      { label: "Archive size", value: formatBytes(byteLength) },
    ];
    if (result.report.archiveVersion !== undefined) {
      facts.push({
        label: "Archive version",
        value: `v${result.report.archiveVersion}`,
      });
    }
    return facts;
  }

  const archive = result.archive;
  switch (check.id) {
    case "container":
      return [
        { label: "Format", value: "POSIX USTAR" },
        { label: "Archive version", value: `v${archive.version}` },
        { label: "Entries", value: String(archive.files.length) },
        { label: "Size", value: formatBytes(byteLength) },
      ];
    case "digests": {
      const listedCount = archive.files.filter(
        (file) => file.path !== "manifest.json",
      ).length;
      return [
        {
          label: "Files matched",
          value: `${listedCount} of ${listedCount}`,
        },
        { label: "Algorithm", value: "SHA-256" },
      ];
    }
    case "canonicalJson": {
      const recordCap =
        (archive.kind === "run-package" && archive.math.isComposed) ||
        archive.kind === "round-counter-package"
          ? MAX_RECORD_V8
          : MAX_RECORD;
      return [
        { label: "Encoding", value: "UTF-8 canonical JSON" },
        { label: "Record cap", value: formatByteLimit(recordCap) },
      ];
    }
    case "identities":
      return extractHashes(archive).map((item) => ({
        label: item.label,
        value: formatShortHash(item.value),
        title: item.value,
      }));
    case "distributionMath":
      if (archive.kind === "round-counter-package") {
        return [
          { label: "Total mass per state", value: "1/1" },
          {
            label: "Stationary RTP",
            value: formatSharePercentExact(archive.stateTable.stationaryRtp, 4),
          },
          {
            label: "Stationary hit rate",
            value: formatSharePercentExact(
              archive.stateTable.stationaryHitRate,
              4,
            ),
          },
          { label: "Chain period", value: String(archive.stateTable.period) },
        ];
      }
      if (stats === null) return [];
      return [
        { label: "Total mass", value: "1/1" },
        { label: "Exact RTP", value: formatSharePercentExact(stats.rtp, 4) },
        {
          label: "Exact hit rate",
          value: formatSharePercentExact(stats.hitRate, 4),
        },
        { label: "Payout buckets", value: String(stats.payoutTable.length) },
      ];
    case "supplements":
      if (archive.kind === "v1-illustrative") {
        return [{ label: "Supplements", value: "None in v1" }];
      }
      if (archive.kind === "round-counter-package") {
        return [{ label: "Supplements", value: "None in v10" }];
      }
      return [
        {
          label: "Math report",
          value: archive.supplements.mathReport ? "Verified" : "Not included",
        },
        {
          label: "Replay evidence",
          value: archive.supplements.replayEvidence
            ? "Verified"
            : "Not included",
        },
        {
          label: "Visual kit",
          value: archive.supplements.visualKit ? "Verified" : "Not included",
        },
      ];
    case "eventLedger":
      if (archive.kind === "round-counter-package") {
        return [
          {
            label: "Stateful v2 rounds",
            value: `${archive.pool.length} of ${archive.pool.length}`,
          },
          {
            label: "Events",
            value: `${archive.odds.eventCount} of ${archive.odds.eventCount}`,
          },
        ];
      }
      if (stats === null) return [];
      return [
        {
          label: "Sequence and mode path",
          value: `${stats.roundCount} of ${stats.roundCount}`,
        },
        {
          label: "Events",
          value: `${stats.eventCount} of ${stats.eventCount}`,
        },
        {
          label: "Running totals",
          value: `${stats.roundCount} of ${stats.roundCount}`,
        },
      ];
    case "visual-kit":
      if (archive.kind !== "run-package" || archive.visualKit === undefined) {
        return [];
      }
      return [
        {
          label: "Symbols",
          value: String(archive.visualKit.manifest.symbols.length),
        },
        { label: "Assets", value: String(archive.visualKit.assets.size) },
      ];
  }
}
