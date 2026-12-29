import { Button, IconButton } from "@slotbench/ui/button";
import { Segmented } from "@slotbench/ui/segmented";
import { StudioIcon } from "../../icons.tsx";
import type { LayoutName } from "../../scene-model.ts";
import { useStudio } from "../../studio-context.tsx";

export function SceneToolbar() {
  const studio = useStudio();
  if (!studio) return null;

  const {
    analysis,
    layout,
    setLayout,
    selectedItem,
    select,
    showMarks,
    toggleMarks,
  } = studio;

  return (
    <>
      <Button
        type="button"
        size="small"
        className="marks-toggle"
        aria-pressed={showMarks}
        onClick={toggleMarks}
      >
        <StudioIcon name="eye" />
        What moves
      </Button>
      {analysis.hasPortraitLayout ? (
        <Segmented<LayoutName>
          className="layout-switch"
          ariaLabel="Layout"
          value={layout}
          onChange={setLayout}
          options={[
            {
              value: "landscape",
              label: (
                <>
                  <StudioIcon name="landscape" className="layout-icon" />
                  <span className="layout-word">Landscape</span>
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
                  <StudioIcon name="portrait" className="layout-icon" />
                  <span className="layout-word">Portrait</span>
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
          <span className="selection-crumb">{selectedItem.name}</span>
          <IconButton
            type="button"
            size="small"
            className="selection-clear"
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
