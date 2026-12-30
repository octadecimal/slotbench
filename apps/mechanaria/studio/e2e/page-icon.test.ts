import { expect, test } from "@playwright/test";

test("studio opens cleanly with a tab icon, plays a round, and logs zero console or HTTP errors", async ({
  page,
}) => {
  const problems: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") problems.push(`console error: ${msg.text()}`);
  });
  page.on("pageerror", (error) => {
    problems.push(`pageerror: ${error.message}`);
  });
  page.on("requestfailed", (req) => {
    problems.push(
      `requestfailed: ${req.url()} (${req.failure()?.errorText ?? "unknown"})`,
    );
  });
  page.on("response", (res) => {
    if (res.status() >= 400) {
      problems.push(`http ${res.status()}: ${res.url()}`);
    }
  });

  await page.goto("/");
  await expect(page).toHaveTitle("Mechanaria studio");

  const iconHref = await page.evaluate(() => {
    const link = document.querySelector<HTMLLinkElement>(
      'link[rel="icon"][type="image/svg+xml"]',
    );
    return link?.href ?? null;
  });
  expect(iconHref, "studio has svg tab icon").not.toBeNull();
  if (iconHref && !iconHref.startsWith("data:image/svg+xml")) {
    const res = await page.request.get(iconHref);
    expect(res.status(), `icon ${iconHref}`).toBe(200);
    expect(await res.text()).toContain("<svg");
  }

  await page
    .getByRole("combobox", { name: "Recorded round" })
    .selectOption({ label: "Nothing wins" });
  await expect(page.getByText("Step 0 of 10")).toBeVisible();
  await page.getByRole("button", { name: "Play round" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Play round" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText("Step 10 of 10", { exact: true })).toBeVisible();

  await page.waitForTimeout(100);
  expect(problems).toEqual([]);
});
