import { expect } from "@playwright/test";
import { test } from "./fixtures";
import { openApp } from "./helpers";

// A phone says time's up in short on the first engine line ("Time's up · 6/9",
// e2e/android/timeUp.spec.ts). A computer has room for it in full in the lines' header.
test("on a computer, time's up is said in full above the lines, not in short on a line", async ({ page }) => {
  await page.clock.install();
  // One depth every 4.5 s: depth 13 at 58.5 s, stopped at 60 s; depth 14 would come at 63 s.
  await openApp(page, "/?engine=deep&depthMs=4500");
  await page.getByRole("navigation", { name: "Main" }).getByText("Analysis").click();
  const depth = page.getByTestId("engine-depth");
  await expect(depth).toHaveText("depth 1", { timeout: 15_000 }); // 4.5–9 s in
  await page.clock.runFor(60_000); // 64.5 s or later
  await expect(depth).toHaveText("Time's up (1 minute) · depth 13 of 15");
  await expect(depth).toBeVisible();
  const short = page.getByTestId("engine-line").first().getByTestId("engine-time-up");
  await expect(short).toHaveText("Time's up · 13/15");
  await expect(short).toBeHidden();
});
