import { Chip } from "@slotbench/ui/chip";
import { Segmented } from "@slotbench/ui/segmented";
import { useState } from "react";
import { StudioIcon } from "../../icons.tsx";
import { sameSelection, type SceneItem } from "../../scene-model.ts";
import { useStudio } from "../../studio-context.tsx";

type RailFilter = "all" | "still";

function ProvisionalThumb({ symbolId }: { readonly symbolId: string }) {
  switch (symbolId) {
    case "sun":
      return (
        <svg className="rail-thumb" viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r="9" fill="#ffac3c" />
        </svg>
      );
    case "moon":
      return (
        <svg className="rail-thumb" viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r="10" fill="#a5cbff" />
          <circle cx="20" cy="13" r="8" fill="#1b1b19" />
        </svg>
      );
    default:
      return (
        <svg className="rail-thumb" viewBox="0 0 32 32" aria-hidden="true">
          <polygon
            points="16,5 19,13 27,13 21,18 23,26 16,21 9,26 11,18 5,13 13,13"
            fill="#ffef9d"
          />
        </svg>
      );
  }
}

function ItemThumb({
  item,
  url,
}: {
  readonly item: SceneItem;
  readonly url: string | undefined;
}) {
  if (item.target.kind === "scene") {
    return (
      <span className="rail-thumb rail-thumb-scene" aria-hidden="true">
        <StudioIcon name="scene" className="rail-scene-icon" />
      </span>
    );
  }
  if (url) {
    return (
      <span className="rail-thumb" aria-hidden="true">
        <img src={url} alt="" />
      </span>
    );
  }
  if (item.thumbnailProvisional) {
    return <ProvisionalThumb symbolId={item.thumbnailProvisional} />;
  }
  return <span className="rail-thumb" aria-hidden="true" />;
}

export function SceneRail() {
  const studio = useStudio();
  const [filter, setFilter] = useState<RailFilter>("all");

  if (!studio) {
    return (
      <div className="rail-heading">
        <h2 className="eyebrow">Scene</h2>
      </div>
    );
  }

  const { analysis, selection, select, thumbnailUrl } = studio;

  const visibleEntries =
    filter === "all"
      ? analysis.railEntries
      : analysis.realItems
          .filter((item) => !item.moves)
          .map((item) => ({ kind: "item" as const, item }));

  return (
    <>
      <div className="rail-heading">
        <h2 className="eyebrow">Scene</h2>
        <span className="spacer" />
        <Segmented<RailFilter>
          className="rail-filter"
          ariaLabel="Show"
          value={filter}
          onChange={setFilter}
          options={[
            {
              value: "all",
              label: `All ${analysis.realItems.length.toString()}`,
            },
            {
              value: "still",
              label: `Still ${analysis.stillCount.toString()}`,
            },
          ]}
        />
      </div>
      <ul className="rail-list">
        {visibleEntries.map((entry) => {
          if (entry.kind === "header") {
            return (
              <li key={entry.id}>
                <div className="rail-row rail-group">{entry.label}</div>
              </li>
            );
          }
          const { item } = entry;
          const selected = sameSelection(selection, item.target);
          const dimmedStill = !item.moves && !item.hasBrokenClip;
          const countText =
            item.clipCount > 0
              ? `${item.clipCount.toString()} clip${item.clipCount > 1 ? "s" : ""}`
              : "still";
          return (
            <li key={item.key}>
              <button
                type="button"
                className={dimmedStill ? "rail-row still" : "rail-row"}
                aria-current={selected ? "true" : undefined}
                style={{
                  paddingLeft: item.indented && filter === "all" ? 24 : 8,
                }}
                onClick={() => {
                  select(item.target);
                }}
              >
                <ItemThumb
                  item={item}
                  url={
                    item.thumbnailId
                      ? thumbnailUrl(item.thumbnailId)
                      : undefined
                  }
                />
                <span className="rail-name">{item.name}</span>
                {item.hasBrokenClip ? (
                  <Chip
                    variant="attention"
                    className="rail-warn-chip"
                    title={
                      item.brokenClips.length === 1
                        ? "One clip can’t be played"
                        : `${item.brokenClips.length.toString()} clips can’t be played`
                    }
                  >
                    <StudioIcon name="warn" className="chip-icon" />
                    clip
                  </Chip>
                ) : null}
                <span className="rail-status">
                  {countText}
                  <i
                    className={item.moves ? "mark" : "mark off"}
                    aria-hidden="true"
                  />
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
