// The browser test build opens dialogs without their motion (docs/testing.md, "Animations in the
// browser tests"): a test that clicks the moment one appears never lands on something still
// sliding in, which a busy WebKit can report as still while its click goes nowhere (#65, #72).
import { expect } from "@playwright/test";
import { test } from "./fixtures";
import { openApp, playMoves } from "./helpers";

test("a dialog is fully open the moment it appears, with nothing in it moving", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "Play the computer" }).click();
  const dialog = page.getByRole("dialog", { name: "Play the computer" });
  await dialog.waitFor({ state: "attached" });
  // Read at once, in the page, without waiting for anything to settle.
  const state = await dialog.evaluate((el) => ({
    opacity: getComputedStyle(el).opacity,
    moving: el.getAnimations({ subtree: true }).length,
  }));
  expect(state).toEqual({ opacity: "1", moving: 0 });
});

test("the game-over card is in place the moment it appears", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "Play the computer" }).click();
  const dialog = page.getByRole("dialog", { name: "Play the computer" });
  await dialog.getByText("White", { exact: true }).click();
  await expect(dialog.getByRole("radio", { name: "White", exact: true })).toBeChecked();
  await dialog.getByRole("button", { name: "Start game" }).click();
  await expect(dialog).toHaveCount(0);
  await playMoves(page, [["e2", "e4"]]);
  await page.getByRole("button", { name: "Resign" }).click();
  const card = page.getByTestId("game-over");
  await card.waitFor({ state: "attached" });
  const moving = await card.evaluate((el) => el.getAnimations().length);
  expect(moving).toBe(0);
});
