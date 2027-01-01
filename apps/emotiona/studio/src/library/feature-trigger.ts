import { conversionTriggerMarkers } from "../round-contract/composed";
import { isActive } from "../round-contract/topology";
import { draftActiveCellCount, draftLayout } from "../model/grid-dimensions";
import type { LinesDraft } from "../model/lines-draft";
import { linesMode, resolveModeDraft } from "../model/mode-overrides";
import { cellWeightRows } from "../model/reel-source";

function maximumTriggerCount(
  draft: LinesDraft,
  symbolId: string,
  modeId: string,
) {
  const active = resolveModeDraft(draft, modeId).draft;
  if (active.source === "independent") {
    return cellWeightRows(active).some(
      ([id, weight]) => id === symbolId && weight > 0,
    )
      ? draftActiveCellCount(active)
      : 0;
  }

  const layout = draftLayout(active);
  // A cyclic draw reveals each reel's active visible window, including wrap.
  return active.strips.reduce((total, strip, reel) => {
    const height = layout.heights[reel] ?? 0;
    const activeRows: number[] = [];
    for (let row = 0; row < height; row++) {
      if (isActive(layout, [reel, row])) activeRows.push(row);
    }
    return (
      total +
      strip.reduce(
        (max, _id, stop) =>
          Math.max(
            max,
            activeRows.reduce(
              (count, row) =>
                count + Number(strip[(stop + row) % strip.length] === symbolId),
              0,
            ),
          ),
        0,
      )
    );
  }, 0);
}

export function preserveFeatureTrigger(before: LinesDraft, after: LinesDraft) {
  const breaksTrigger = (
    symbolId: string,
    targetModeId: string,
    threshold: number,
  ) => {
    const from = maximumTriggerCount(before, symbolId, targetModeId);
    const to = maximumTriggerCount(after, symbolId, targetModeId);
    return (from >= threshold && to < threshold) || (from > 0 && to === 0);
  };

  if (before.freeSpins) {
    const { modeId, symbolId, conversion } = before.freeSpins;
    // A conversion needs three markers on the paid grid and any one after it.
    const entryThreshold = conversion
      ? conversionTriggerMarkers
      : before.freeSpins.entryThreshold;
    const retriggerThreshold = conversion
      ? 1
      : before.freeSpins.retriggerThreshold;
    if (breaksTrigger(symbolId, linesMode.id, entryThreshold))
      throw new Error(
        `This reel change would make the Free Spins entry trigger “${symbolId}” unreachable.`,
      );
    if (breaksTrigger(symbolId, modeId, retriggerThreshold))
      throw new Error(
        `This reel change would make the Free Spins ${conversion ? "stage marker" : "retrigger"} “${symbolId}” unreachable.`,
      );
  }
  if (before.holdSpin) {
    const { modeId, symbolId, entryThreshold } = before.holdSpin;
    if (breaksTrigger(symbolId, linesMode.id, entryThreshold))
      throw new Error(
        `This reel change would make the Hold & Spin entry trigger “${symbolId}” unreachable.`,
      );
    if (breaksTrigger(symbolId, modeId, 1))
      throw new Error(
        `This reel change would make the Hold & Spin lock symbol “${symbolId}” unreachable.`,
      );
  }
  return after;
}
