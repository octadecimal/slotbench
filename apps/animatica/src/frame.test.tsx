import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { Frame } from "./frame.tsx";

function FirstToolbarView() {
  return <span data-view="first">First</span>;
}

function SecondToolbarView() {
  return <span data-view="second">Second</span>;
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
});
