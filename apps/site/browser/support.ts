import type { Page } from "@playwright/test";

export const paths = ["/", "/emotiona", "/scenaria", "/animatica", "/mechanaria"];

/** Collects everything that should never happen on this page. */
export function watch(page: Page, baseURL: string) {
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => problems.push(`error: ${error.message}`));
  page.on("requestfailed", (request) => problems.push(`failed: ${request.url()}`));
  page.on("response", (response) => {
    if (response.status() >= 400) problems.push(`${response.status()}: ${response.url()}`);
  });
  page.on("request", (request) => {
    if (new URL(request.url()).origin !== baseURL) problems.push(`third party: ${request.url()}`);
  });
  return problems;
}
