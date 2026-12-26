import { Button } from "@slotbench/ui/button";
import { useEffect, useState } from "react";
import { maxCellWeight } from "../../round-contract/independent";
import { resolveLines } from "../../round-contract/resolution";
import { linesAuthoringJson } from "../../model/lines-draft";
import type { LinesDraft } from "../../model/lines-draft";
import {
  featureIndependentWeights,
  revertSection,
  withFeatureIndependentWeights,
} from "../../model/mode-overrides";
import { cellWeightRows } from "../../model/reel-source";

export function MathIdentity({ value }: { value: LinesDraft }) {
  const [hash, setHash] = useState("");
  useEffect(() => {
    let current = true;
    void resolveLines(linesAuthoringJson(value)).then(
      ({ mathHash }) => {
        if (current) setHash(mathHash);
      },
      () => {
        if (current) setHash("Unavailable");
      },
    );
    return () => {
      current = false;
    };
  }, [value]);
  return (
    <p className="studio-feature-identity">
      Math hash <output aria-label="Math hash">{hash || "Resolving…"}</output>
    </p>
  );
}

export function FeatureDistribution({
  value,
  modeId: requestedModeId,
  modeName = "Free Spins",
  edit,
}: {
  value: LinesDraft;
  modeId?: string;
  modeName?: string;
  edit: (label: string, change: (current: LinesDraft) => unknown) => void;
}) {
  const modeId = requestedModeId ?? value.freeSpins?.modeId ?? "free-spins";
  const reelsOverride = value.modeOverrides?.[modeId]?.reels;
  const weights = featureIndependentWeights(value, modeId);
  const weighted =
    weights !== undefined ||
    (reelsOverride === undefined && value.source === "independent");
  const rows = weights ?? cellWeightRows(value);
  const strips = reelsOverride?.strips ?? value.strips;
  return (
    <div className="studio-feature-distribution">
      <p>
        {weights
          ? "Feature override · Independent cell weights"
          : reelsOverride
            ? "Feature override · Cyclic reel strips"
            : weighted
              ? "Inherited · Independent cell weights"
              : "Inherited · Cyclic reel strips"}
      </p>
      {weighted ? (
        <form
          key={JSON.stringify(rows)}
          className="studio-feature-weights-form"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            edit(`Edit ${modeName} weights`, (current) =>
              withFeatureIndependentWeights(
                current,
                rows.map(([id]) => [id, Number(form.get(id))] as const),
                modeId,
              ),
            );
          }}
        >
          <div className="studio-feature-weights">
            {rows.map(([id, weight]) => (
              <label key={id}>
                {value.symbols.find((symbol) => symbol.id === id)?.name}
                <input
                  type="number"
                  name={id}
                  min={0}
                  max={maxCellWeight}
                  step={1}
                  defaultValue={weight}
                  required
                  readOnly={!weights}
                />
              </label>
            ))}
          </div>
          {weights && (
            <Button
              type="submit"
              variant="primary"
              wrap
              className="studio-preview-full"
            >
              Apply weights
            </Button>
          )}
        </form>
      ) : (
        <p>Stops per reel {strips.map((strip) => strip.length).join(" · ")}</p>
      )}
      {reelsOverride ? (
        <Button
          type="button"
          variant="secondary"
          wrap
          className="studio-preview-full"
          onClick={() =>
            edit(`Restore ${modeName} inheritance`, (current) =>
              revertSection(current, modeId, "reels"),
            )
          }
        >
          Restore inheritance
        </Button>
      ) : (
        <Button
          type="button"
          variant="secondary"
          wrap
          className="studio-preview-full"
          onClick={() =>
            edit(`Override ${modeName} source`, (current) =>
              withFeatureIndependentWeights(
                current,
                cellWeightRows(current),
                modeId,
              ),
            )
          }
        >
          Override with cell weights
        </Button>
      )}
    </div>
  );
}
