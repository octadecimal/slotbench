import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { Frame } from "./frame.tsx";

function FirstToolbarView() {
  return <span data-view="first">First</span>;
}

function SecondToolbarView() {
  return <span data-view="second">Second</span>;
}

function CustomDownloadMeter() {
  return (
    <button type="button" className="download-meter" data-custom-meter="true">
      Custom meter
    </button>
  );
}

function NullTimeView() {
  return null;
}

function PopulatedTimeView() {
  return <div>Time content</div>;
}

describe("Frame view registry", () => {
  test("renders multiple views for one region in fixed order", () => {
    const html = renderToStaticMarkup(
      <Frame registry={{ toolbar: [FirstToolbarView, SecondToolbarView] }} />,
    );
    const toolbarMatch = /role="toolbar"[^>]*>([\s\S]*?)<\/div>/.exec(html);
    expect(toolbarMatch).not.toBeNull();
    const toolbarHtml = toolbarMatch?.[1] ?? "";
    const firstIndex = toolbarHtml.indexOf('data-view="first"');
    const secondIndex = toolbarHtml.indexOf('data-view="second"');
    expect(firstIndex).toBeGreaterThan(-1);
    expect(secondIndex).toBeGreaterThan(firstIndex);
  });

  test("default top registry omits the demo meter and accepts a replacement top view", () => {
    const defaultHtml = renderToStaticMarkup(<Frame />);
    expect(defaultHtml).not.toContain('class="download-meter"');
    expect(defaultHtml).not.toContain("3.11");

    const replacedHtml = renderToStaticMarkup(
      <Frame registry={{ top: [CustomDownloadMeter] }} />,
    );
    expect(replacedHtml.match(/class="download-meter"/g)).toHaveLength(1);
    expect(replacedHtml).toContain('data-custom-meter="true"');
  });

  test("time strip is strictly empty when its view returns null and populated otherwise", () => {
    const emptyHtml = renderToStaticMarkup(
      <Frame registry={{ time: [NullTimeView] }} />,
    );
    expect(emptyHtml).toContain(
      '<section class="time-strip" aria-label="Time"></section>',
    );

    const populatedHtml = renderToStaticMarkup(
      <Frame registry={{ time: [PopulatedTimeView] }} />,
    );
    expect(populatedHtml).toContain(
      '<section class="time-strip" aria-label="Time"><div>Time content</div></section>',
    );
  });
});
