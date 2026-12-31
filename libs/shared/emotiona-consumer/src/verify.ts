/**
 * Unified synchronous offline verifier for Emotiona `.tar` consumer archives
 * (`v1` illustrative and `v2`–`v9` verified/development run packages).
 */

import { parseCanonicalJsonObject, type JsonObject } from "./canonical-json.js";
import {
  CORE_ARCHIVE_VERSION,
  ROUND_COUNTER_ARCHIVE_VERSION,
  VISUAL_KIT_ARCHIVE_VERSION,
} from "./identities.js";
import {
  OFFLINE_BOUNDARY,
  type ArchiveKind,
  type VerificationChecks,
  type VerificationResult,
  type VerificationStageName,
  type VerificationStageResult,
} from "./types.js";
import { UstarReader, type UstarEntry } from "./ustar.js";
import { verifyRoundCounterArchive } from "./verify-round-counter.js";
import { RUN_MANIFEST_LIMIT, verifyRunArchive } from "./verify-run.js";
import { StageFailure, verifyV1Archive } from "./verify-v1.js";

export interface VerifyArchiveOptions {
  /**
   * Optional maximum total archive byte size to guard untrusted browser drops.
   */
  readonly maxArchiveBytes?: number;
}

const STAGE_ORDER: readonly VerificationStageName[] = [
  "container",
  "digests",
  "canonicalJson",
  "identities",
  "distributionMath",
  "supplements",
  "eventLedger",
];

function makeFailureChecks(
  failedStage: VerificationStageName,
  message: string,
): VerificationChecks {
  const result: Record<VerificationStageName, VerificationStageResult> = {
    container: { status: "skipped", message: "not reached" },
    digests: { status: "skipped", message: "not reached" },
    canonicalJson: { status: "skipped", message: "not reached" },
    identities: { status: "skipped", message: "not reached" },
    distributionMath: { status: "skipped", message: "not reached" },
    supplements: { status: "skipped", message: "not reached" },
    eventLedger: { status: "skipped", message: "not reached" },
  };
  for (const stage of STAGE_ORDER) {
    if (stage === failedStage) {
      result[stage] = { status: "fail", message };
      break;
    }
    result[stage] = { status: "pass", message: "verified" };
  }
  return result;
}

export function verifyArchive(
  bytes: Uint8Array,
  options?: VerifyArchiveOptions,
): VerificationResult {
  if (
    options?.maxArchiveBytes !== undefined &&
    bytes.length > options.maxArchiveBytes
  ) {
    const message = "archive exceeds maximum allowed size";
    return {
      ok: false,
      error: { stage: "container", message },
      report: {
        ok: false,
        archiveKind: undefined,
        archiveVersion: undefined,
        checks: makeFailureChecks("container", message),
        offlineBoundary: OFFLINE_BOUNDARY,
      },
    };
  }

  const reader = new UstarReader(bytes);
  let manifestEntry: UstarEntry;
  try {
    manifestEntry = reader.readEntry("manifest.json", RUN_MANIFEST_LIMIT);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "invalid USTAR manifest header";
    return {
      ok: false,
      error: { stage: "container", message },
      report: {
        ok: false,
        archiveKind: undefined,
        archiveVersion: undefined,
        checks: makeFailureChecks("container", message),
        offlineBoundary: OFFLINE_BOUNDARY,
      },
    };
  }

  let manifestObj: JsonObject;
  try {
    manifestObj = parseCanonicalJsonObject(manifestEntry.bytes);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "noncanonical manifest JSON";
    return {
      ok: false,
      error: { stage: "canonicalJson", message },
      report: {
        ok: false,
        archiveKind: undefined,
        archiveVersion: undefined,
        checks: makeFailureChecks("canonicalJson", message),
        offlineBoundary: OFFLINE_BOUNDARY,
      },
    };
  }

  const rawVersion = manifestObj["version"];
  const archiveVersion =
    typeof rawVersion === "number" && Number.isInteger(rawVersion)
      ? rawVersion
      : undefined;
  const archiveKind: ArchiveKind | undefined =
    archiveVersion === 1
      ? "v1-illustrative"
      : archiveVersion === ROUND_COUNTER_ARCHIVE_VERSION
        ? "round-counter-package"
        : archiveVersion !== undefined &&
            archiveVersion >= CORE_ARCHIVE_VERSION &&
            archiveVersion <= VISUAL_KIT_ARCHIVE_VERSION
          ? "run-package"
          : undefined;

  if (archiveVersion === 1) {
    try {
      const { archive, checks } = verifyV1Archive(
        reader,
        manifestEntry,
        manifestObj,
      );
      return {
        ok: true,
        archive,
        report: {
          ok: true,
          archiveKind: "v1-illustrative",
          archiveVersion: 1,
          checks,
          offlineBoundary: OFFLINE_BOUNDARY,
        },
      };
    } catch (err) {
      const stage = err instanceof StageFailure ? err.stage : "canonicalJson";
      const message =
        err instanceof Error ? err.message : "v1 archive verification failed";
      const checks =
        err instanceof StageFailure && err.checks !== undefined
          ? err.checks
          : makeFailureChecks(stage, message);
      return {
        ok: false,
        error: { stage, message },
        report: {
          ok: false,
          archiveKind: "v1-illustrative",
          archiveVersion: 1,
          checks,
          offlineBoundary: OFFLINE_BOUNDARY,
        },
      };
    }
  }

  if (
    archiveVersion !== undefined &&
    archiveVersion >= CORE_ARCHIVE_VERSION &&
    archiveVersion <= VISUAL_KIT_ARCHIVE_VERSION
  ) {
    try {
      const { archive, checks } = verifyRunArchive(
        reader,
        manifestEntry,
        manifestObj,
      );
      return {
        ok: true,
        archive,
        report: {
          ok: true,
          archiveKind: "run-package",
          archiveVersion: archive.version,
          checks,
          offlineBoundary: OFFLINE_BOUNDARY,
        },
      };
    } catch (err) {
      const stage = err instanceof StageFailure ? err.stage : "canonicalJson";
      const message =
        err instanceof Error ? err.message : "run archive verification failed";
      const checks =
        err instanceof StageFailure && err.checks !== undefined
          ? err.checks
          : makeFailureChecks(stage, message);
      return {
        ok: false,
        error: { stage, message },
        report: {
          ok: false,
          archiveKind: "run-package",
          archiveVersion,
          checks,
          offlineBoundary: OFFLINE_BOUNDARY,
        },
      };
    }
  }

  if (archiveVersion === ROUND_COUNTER_ARCHIVE_VERSION) {
    try {
      const { archive, checks } = verifyRoundCounterArchive(
        reader,
        manifestEntry,
        manifestObj,
      );
      return {
        ok: true,
        archive,
        report: {
          ok: true,
          archiveKind: "round-counter-package",
          archiveVersion: ROUND_COUNTER_ARCHIVE_VERSION,
          checks,
          offlineBoundary: OFFLINE_BOUNDARY,
        },
      };
    } catch (err) {
      const stage = err instanceof StageFailure ? err.stage : "canonicalJson";
      const message =
        err instanceof Error
          ? err.message
          : "round-counter archive verification failed";
      const checks =
        err instanceof StageFailure && err.checks !== undefined
          ? err.checks
          : makeFailureChecks(stage, message);
      return {
        ok: false,
        error: { stage, message },
        report: {
          ok: false,
          archiveKind: "round-counter-package",
          archiveVersion: ROUND_COUNTER_ARCHIVE_VERSION,
          checks,
          offlineBoundary: OFFLINE_BOUNDARY,
        },
      };
    }
  }

  const message = "unsupported archive version";
  return {
    ok: false,
    error: { stage: "canonicalJson", message },
    report: {
      ok: false,
      archiveKind,
      archiveVersion,
      checks: makeFailureChecks("canonicalJson", message),
      offlineBoundary: OFFLINE_BOUNDARY,
    },
  };
}
