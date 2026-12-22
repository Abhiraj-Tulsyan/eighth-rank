import { expect } from "@playwright/test";
import { test } from "./fixtures";
import { openApp } from "./helpers";

// A phone says time's up in short on the first engine line ("Time's up · 6/9",
// e2e/android/timeUp.spec.ts). A computer has room for it in full in the lines' header.
test("on a computer, time's up is said in full above the lines, not in short on a line", async ({ page }) => {
  await page.clock.install();
  // One depth every 3.9 s: depth 15 at 58.5 s, stopped at 60 s; depth 16 would come at 62.4 s.
  await openApp(page, "/?engine=deep&depthMs=3900");
  await page.getByRole("navigation", { name: "Main" }).getByText("Analysis").click();
  const depth = page.getByTestId("engine-depth");
  await expect(depth).toHaveText("depth 1"); // 3.9–7.8 s in
  await page.clock.runFor(60_000); // 63.9 s or later
  await expect(depth).toHaveText("Time's up (1 minute) · depth 15 of 22");
  await expect(depth).toBeVisible();
  const short = page.getByTestId("engine-line").first().getByTestId("engine-time-up");
  await expect(short).toHaveText("Time's up · 15/22");
  await expect(short).toBeHidden();
});
