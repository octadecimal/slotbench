import { useEffect, useState } from "react";
import { readSnapshotWagerCost } from "../model/wager-modes";
import { readGenerationInput } from "../runs/client";

/** Reads a saved or live generation run's own wager cost, or `null` while unknown. */
export function useRunWager(
  runId: string | undefined,
  expectedDigest: string | undefined,
): bigint | null {
  const key = runId ? `${runId}|${expectedDigest ?? ""}` : null;
  const [cache, setCache] = useState<{
    readonly key: string;
    readonly wager: bigint | null;
  } | null>(null);

  useEffect(() => {
    if (!key || !runId) return;
    if (cache?.key === key) return;
    const controller = new AbortController();
    void readGenerationInput(runId, controller.signal)
      .then((artifact) => {
        if (controller.signal.aborted) return;
        if (
          expectedDigest !== undefined &&
          artifact.digest !== expectedDigest
        ) {
          setCache({ key, wager: null });
          return;
        }
        try {
          setCache({ key, wager: readSnapshotWagerCost(artifact.data) });
        } catch {
          setCache({ key, wager: null });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setCache({ key, wager: null });
        }
      });
    return () => controller.abort();
  }, [cache?.key, expectedDigest, key, runId]);

  if (!key) return null;
  return cache?.key === key ? cache.wager : null;
}
