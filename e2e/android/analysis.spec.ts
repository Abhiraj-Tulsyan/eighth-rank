import { expect, test } from "@playwright/test";
import { clickMove } from "../helpers";
import { open, PHONES, problems } from "./phone";

for (const [width, height] of PHONES)
  test(`Analysis on a phone of ${width} by ${height}: New board asks before moves are lost`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await open(page);
    await page.getByRole("button", { name: "Analysis", exact: true }).click();
    const again = page.getByRole("button", { name: "New board" });
    const moves = page.locator("[data-node]");
    const question = page.getByRole("dialog", { name: "Start a new board?" });
    await clickMove(page, "e2", "e4");
    await expect(moves).toHaveCount(1);
    await again.click();
    await expect(question).toHaveCSS("opacity", "1");
    expect(await problems(page, '[role="dialog"]')).toEqual([]);
    await question.getByRole("button", { name: "Cancel" }).click();
    await expect(question).toHaveCount(0);
    await expect(moves).toHaveCount(1);
    await again.click();
    await question.getByRole("button", { name: "New board" }).click();
    await expect(moves).toHaveCount(0);
    // Nothing to lose now: no question.
    await again.click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
