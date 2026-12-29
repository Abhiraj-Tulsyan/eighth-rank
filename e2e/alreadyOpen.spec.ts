/**
 * The window of a second copy of 8th Rank (public/already-open.html). Its size, and the "close" its
 * button leads to, are those in src-tauri/src/one_copy.rs.
 */
import { expect, test } from "./fixtures";

test("a second copy's window shows its whole text, and Enter presses Close", async ({ page }) => {
  await page.setViewportSize({ width: 440, height: 240 });
  await page.goto("/already-open.html");
  await expect(page.getByRole("alertdialog", { name: "8th Rank is already open." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Close" })).toBeFocused();
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  expect(height).toBeLessThanOrEqual(240);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/close\??$/);
});
