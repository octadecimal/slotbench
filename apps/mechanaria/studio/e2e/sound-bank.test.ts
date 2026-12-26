import { expect, test } from "@playwright/test";

declare global {
  interface Window {
    readonly bankVoices: { loops: boolean; ended: boolean }[];
  }
}

test("the bank plays Pocket Lines' sounds, one at a time", async ({ page }) => {
  await page.addInitScript(() => {
    const voices: Window["bankVoices"] = [];
    Object.assign(window, { bankVoices: voices });
    const start = Reflect.get<AudioBufferSourceNode, "start">(
      AudioBufferSourceNode.prototype,
      "start",
    );
    AudioBufferSourceNode.prototype.start = function (...args) {
      const voice = { loops: this.loop, ended: false };
      voices.push(voice);
      this.addEventListener("ended", () => (voice.ended = true), {
        once: true,
      });
      start.apply(this, args);
    };
  });
  const voices = () => page.evaluate(() => window.bankVoices);
  await page.goto("/");
  const dock = page.getByRole("region", { name: "Dock" });
  await dock.getByRole("tab", { name: /^Sound bank/ }).click();
  const table = dock.getByRole("table", { name: "Sounds" });
  const button = (name: string) =>
    table.getByRole("button", { name, exact: true });

  await expect(table.getByRole("row", { name: /^Table music/ })).toContainText(
    "No file",
  );
  await expect(button("Play Table music")).toHaveCount(0);

  // A sound that loops plays until it is stopped.
  await button("Play Reel spin").click();
  await expect(button("Stop Reel spin")).toBeVisible();
  expect(await voices()).toEqual([{ loops: true, ended: false }]);

  // A second one ends the first.
  await button("Play Count-up tick").click();
  await expect(button("Stop Count-up tick")).toBeVisible();
  await expect(button("Play Reel spin")).toBeVisible();
  await expect
    .poll(async () => (await voices()).map(({ ended }) => ended))
    .toEqual([true, false]);
  await button("Stop Count-up tick").press("Enter");
  await expect(button("Play Count-up tick")).toBeFocused();
  await expect
    .poll(async () => (await voices()).map(({ ended }) => ended))
    .toEqual([true, true]);

  // One that ends by itself turns its button back.
  await button("Play Line win").click();
  await expect.poll(async () => (await voices()).length).toBe(3);
  await expect(button("Play Line win")).toBeVisible();
  expect((await voices())[2]).toEqual({ loops: false, ended: true });

  // Its panel says what uses it, and leads there.
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await table.getByText("Line win", { exact: true }).click();
  await expect(
    inspector.getByRole("heading", { name: "Line win" }),
  ).toBeVisible();
  const used = inspector.getByRole("region", { name: "Used by" });
  await used.getByRole("button").first().press("Enter");
  await expect(
    inspector.getByRole("heading", { name: "Line win" }),
  ).toHaveCount(0);
  await expect(button("Line win")).not.toHaveAttribute("aria-current");

  // The bank stays in front, with its own tab.
  await expect(table).toBeVisible();
});
