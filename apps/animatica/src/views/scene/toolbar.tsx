import { Button, IconButton } from "@slotbench/ui/button";
import { Segmented } from "@slotbench/ui/segmented";
import { StudioIcon } from "../../icons.tsx";
import type { LayoutName } from "../../scene-model.ts";
import { useStudio } from "../../studio-context.tsx";

type ViewMode = "scene" | "solo";

export function SceneToolbar() {
  const studio = useStudio();
  if (!studio) return null;

  const {
    analysis,
    layout,
    setLayout,
    selectedItem,
    openSequence,
    select,
    solo,
    canSolo,
    setSolo,
    showMarks,
    toggleMarks,
    activeMoment,
    momentDone,
  } = studio;

  const soloTitle = !selectedItem
    ? "Select something first"
    : !canSolo
      ? selectedItem.target.kind === "scene"
        ? "Select an element or symbol"
        : `${selectedItem.name} isn’t in this layout`
      : undefined;

  return (
    <>
      <Segmented<ViewMode>
        className="view-switch"
        ariaLabel="View"
        value={solo ? "solo" : "scene"}
        onChange={(next) => {
          setSolo(next === "solo");
        }}
        options={[
          {
            value: "scene",
            label: (
              <>
                <span className="lng">Whole scene</span>
                <span className="sht">Scene</span>
              </>
            ),
            attributes: {
              "aria-label": "Whole scene",
            },
          },
          {
            value: "solo",
            label: "Solo",
            disabled: !canSolo,
            ...(soloTitle !== undefined
              ? { attributes: { title: soloTitle } }
              : {}),
          },
        ]}
      />
      {!solo && activeMoment !== null ? (
        <div className="pvnote" role="status">
          <span className="dot c-mec" aria-hidden="true" />
          <span className="pvnote-long">
            Preview of “{activeMoment}”{momentDone ? ", finished" : ""}
            <span className="long"> · timing belongs to Mechanaria</span>
          </span>
          <span className="pvnote-short">
            Preview:{" "}
            <span className="pvnote-name">{activeMoment}</span>
            {momentDone ? ", finished" : ""}
          </span>
        </div>
      ) : !solo && !openSequence ? (
        <Button
          type="button"
          size="small"
          className="marks-toggle"
          aria-pressed={showMarks}
          aria-label="What moves"
          title="What moves"
          onClick={toggleMarks}
        >
          <StudioIcon name="eye" />
          <span className="lng">What moves</span>
        </Button>
      ) : null}
      {analysis.hasPortraitLayout ? (
        <Segmented<LayoutName>
          className="layout-switch lay"
          ariaLabel="Layout"
          value={layout}
          onChange={setLayout}
          options={[
            {
              value: "landscape",
              label: (
                <>
                  <StudioIcon name="landscape" className="layout-icon ic" />
                  <span className="layout-word w">Landscape</span>
                </>
              ),
              attributes: {
                "aria-label": "Landscape",
                title: "Landscape",
              },
            },
            {
              value: "portrait",
              label: (
                <>
                  <StudioIcon name="portrait" className="layout-icon ic" />
                  <span className="layout-word w">Portrait</span>
                </>
              ),
              attributes: {
                "aria-label": "Portrait",
                title: "Portrait",
              },
            },
          ]}
        />
      ) : null}
      <span className="spacer" />
      {selectedItem ? (
        <>
          <span className="selection-crumb">
            {openSequence
              ? `${selectedItem.name} › ${openSequence.name}`
              : selectedItem.name}
          </span>
          <IconButton
            type="button"
            size="small"
            className="selection-clear clr"
            label="Clear selection"
            title="Clear selection (Esc)"
            onClick={() => {
              select(null);
            }}
          >
            <StudioIcon name="x" />
          </IconButton>
        </>
      ) : null}
    </>
  );
}
