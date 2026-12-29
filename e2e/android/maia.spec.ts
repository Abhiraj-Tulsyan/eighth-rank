import { expect } from "@playwright/test";
import { test } from "../fixtures";
import { clickMove } from "../helpers";
import { open, PHONES, problems } from "./phone";

/**
 * Maia on the phone (e2e/maia.spec.ts says how the test Maia plays): the same choice of
 * opponent, and its name beside the score. Everything must be whole on every phone.
 */
for (const [width, height] of PHONES) {
  test.describe(`a phone of ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test("choosing Maia and playing it: all text whole, the name on one line beside a hint", async ({
      page,
    }) => {
      await open(page);
      await page.getByRole("button", { name: "Computer", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Play the computer" });
      await expect(dialog).toHaveCSS("opacity", "1");
      await dialog.getByText("Maia", { exact: true }).click();
      await dialog.getByText("White", { exact: true }).click();
      await expect(dialog.getByTestId("level-description")).toHaveText("1000");
      if (height > width) expect(await problems(page, '[role="dialog"]')).toEqual([]);
      await dialog.getByRole("button", { name: "Start game" }).click();
      await expect(dialog).toHaveCount(0);
      const top = page.locator('[data-board-page="play"]');
      await expect(top.getByRole("button", { name: "Hint" })).toBeVisible();
      await expect(top.getByText("1000")).toBeVisible();
      expect(await problems(page, '[data-board-page="play"]', ["Maia 1000", "1000"])).toEqual([]);
      await clickMove(page, "e2", "e4");
      // Stockfish would play a5.
      await expect(page.getByRole("button", { name: "Nh6", exact: true })).toBeVisible();
      // Stockfish judges: its score and its hint.
      await expect(page.getByTestId("play-score")).toHaveText(/\d/);
      await top.getByRole("button", { name: "Hint" }).click();
      await expect(top.getByRole("button", { name: "Show where" })).toBeEnabled();
      expect(await problems(page, '[data-board-page="play"]', ["White to move"])).toEqual([]);
      await page.getByRole("button", { name: "Resign", exact: true }).click();
      await page.getByRole("button", { name: "Confirm resignation" }).click();
      await expect(page.getByRole("alertdialog")).toContainText("Maia 1000 won");
    });

    test("its file missing: the reason is whole, once, and Stockfish never moves for it", async ({
      page,
    }) => {
      await open(page, [["play.opponent", '"maia"']], "./?maia=missing");
      await page.getByRole("button", { name: "Computer", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Play the computer" });
      await dialog.getByText("White", { exact: true }).click();
      await dialog.getByRole("button", { name: "Start game" }).click();
      await expect(dialog).toHaveCount(0);
      await clickMove(page, "e2", "e4");
      const alert = page.getByRole("alert", { name: "The computer could not move" });
      await expect(alert).toContainText("Maia's file cannot be read. Install 8th Rank again.");
      await alert.scrollIntoViewIfNeeded();
      expect(await problems(page, '[role="alert"]')).toEqual([]);
      await expect(page.getByTestId("move-strip").getByRole("button")).toHaveCount(1);
    });

    test("Stockfish missing: Maia still plays, and the reason there is no hint is whole", async ({
      page,
    }) => {
      await open(page, [["play.opponent", '"maia"']], "./?engine=missing");
      await page.getByRole("button", { name: "Computer", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Play the computer" });
      await dialog.getByText("White", { exact: true }).click();
      await dialog.getByRole("button", { name: "Start game" }).click();
      await expect(dialog).toHaveCount(0);
      await clickMove(page, "e2", "e4");
      await expect(page.getByRole("button", { name: "Nh6", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Hint" }).click();
      await expect(page.getByText("No hint: Stockfish is not running.")).toBeVisible();
      expect(await problems(page, '[data-board-page="play"]')).toEqual([]);
    });
  });
}
