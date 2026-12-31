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

// The Closed Ruy Lopez, ten moves each: longer than the line of moves on any phone.
const RUY_LOPEZ =
  "e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5a4 g8f6 e1g1 f8e7 f1e1 b7b5 a4b3 d7d6 c2c3 e8g8 h2h3 c6b8 d2d4 b8d7";

test("the move on the board stays in the line of moves when the marks come (#174)", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await open(page);
  await page.getByRole("button", { name: "Friend", exact: true }).click();
  await page.getByRole("button", { name: "Start game" }).click();
  const played = page.getByTestId("move-strip").getByRole("button");
  for (const [i, move] of RUY_LOPEZ.split(" ").entries()) {
    await clickMove(page, move.slice(0, 2), move.slice(2));
    await expect(played).toHaveCount(i + 1);
  }
  await page.getByRole("button", { name: "Analyse this position" }).click();
  const shown = page.locator("[data-node][data-current]");
  await expect(shown).toHaveText(/^Nbd7/);
  await expect(shown).toBeInViewport({ ratio: 1 });
  // Every move is marked, each a little wider than before.
  await expect(page.getByTestId("move-quality")).toHaveCount(20);
  await expect(shown).toBeInViewport({ ratio: 1 });
  // The phone is turned: the line gets shorter.
  for (const [width, height] of [
    [712, 360],
    [360, 640],
    // Upright the line was longer and the browser moved it by itself: no hand did.
    [712, 360],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(shown).toBeInViewport({ ratio: 1 });
  }
});
