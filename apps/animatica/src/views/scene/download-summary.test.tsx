import type { ElementSizeEntry } from "@slotbench/animatica-document";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ElementDownloadSummary } from "./download-summary.tsx";

const markup = (meshBytes: ElementSizeEntry["meshBytes"]) =>
  renderToStaticMarkup(
    <ElementDownloadSummary
      selectedItem={{ target: { kind: "symbol", id: "fox" } }}
      elSizes={{
        targetKey: "symbol:fox",
        totalBytes: meshBytes,
        meshBytes,
        clipsBytes: 100,
        hasRig: true,
        hasExtraRigPictures: false,
        soleAnimation: false,
        clipCount: 1,
        hasSharedPicture: false,
      }}
      motionPlayerBytes="not-known"
    />,
  );

/** The mesh note's opening tag. */
const note = (html: string) =>
  /<p[^>]*>(?=The mesh is already paid for\.)/.exec(html)?.[0];

describe("a jointed element's download", () => {
  it("keeps the mesh note's space, unseen, until the mesh has a number", () => {
    expect(note(markup("not-known"))).toContain("visibility:hidden");
    expect(note(markup(500))).toBeDefined();
    expect(note(markup(500))).not.toContain("visibility");
  });
});
