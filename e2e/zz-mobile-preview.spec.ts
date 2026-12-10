// Local preview of phone and tablet sizes (git-ignored output in screenshots/mobile/).
// Run: SCREENSHOTS=1 pnpm exec playwright test zz-mobile-preview --project=chromium
import { expect, test } from "@playwright/test";
import { openApp, playMoves } from "./helpers";

test.skip(!process.env.SCREENSHOTS, "only for local visual checks");

for (const [name, width, height] of [
  ["phone", 412, 915],
  ["tablet", 820, 1180],
] as const) {
  test(`${name} ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openApp(page);
    await page.screenshot({ path: `screenshots/mobile/${name}-1-start.png` });
    await page.getByRole("button", { name: "Play the computer" }).click();
    const dialog = page.getByRole("dialog", { name: "Play the computer" });
    await dialog.getByRole("button", { name: "Start game" }).click();
    await expect(dialog).toBeHidden();
    await playMoves(page, [["e2", "e4"]]).catch(() => undefined);
    await page.waitForTimeout(600);
    await page.screenshot({ path: `screenshots/mobile/${name}-2-game.png`, fullPage: true });
  });
}
