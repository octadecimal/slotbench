import { Chip } from "@slotbench/ui/chip";
import { readRound, stepName } from "mechanaria-studio-editing/round";
import type { Studio } from "mechanaria-studio-editing/studio";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { useMemo } from "react";

/** Where the preview is in the recorded round. */
export function StepChip({ studio }: { readonly studio: Studio }) {
  const { reading } = useReadable(studio.document);
  const { round: shown, step } = useReadable(studio.preview);
  const round = studio.rounds.find(({ id }) => id === shown);
  const read = useMemo(
    () => round && readRound(round, reading.graph),
    [round, reading.graph],
  );
  return (
    <Chip className={step > 0 ? "studio-step" : undefined}>
      {read ? stepName(step, read) : `Step ${step}`}
    </Chip>
  );
}
