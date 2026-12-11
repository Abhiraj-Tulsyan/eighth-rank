import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";
import { clickMove, openApp } from "./helpers";

const feedback = (page: Page) => page.getByTestId("puzzle-feedback");
/** The squares tinted red after a wrong move, "from" or "to" and the square. */
const wrongTint = (page: Page) =>
  page
    .locator('[data-testid="board"] [data-mark="wrong-move"]')
    .evaluateAll((els) => els.map((e) => `${e.getAttribute("data-end")} ${e.getAttribute("data-square")}`));

async function openPuzzles(page: Page) {
  await openApp(page);
  await page.getByRole("navigation", { name: "Main" }).getByText("Puzzles").click();
  await expect(page.getByRole("tab", { name: "Lichess puzzles" })).toHaveAttribute("aria-selected", "true");
}

test.describe("puzzles", () => {
  test("a mate in one: the opponent's move is played, you find the mate", async ({ page }) => {
    await openPuzzles(page);
    await expect(feedback(page)).toHaveText("Your turn: find the best move for White.");
    await expect(page.getByTestId("puzzle-last-move")).toHaveText("Black played 1… a6");
    // The same move as a yellow arrow (a pale blue one looked murky green on the highlighted squares).
    await expect(page.locator("svg.cg-shapes line")).toHaveAttribute("stroke", "#f5c400");
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "white");
    await expect(page.getByTestId("puzzle-stats")).toHaveText("Solved 0 of 2 easy puzzles");
    await clickMove(page, "b1", "b8"); // Rb8#, back-rank mate
    await expect(feedback(page)).toHaveText("Solved!");
    await expect(page.getByTestId("puzzle-rating")).toHaveText("Rating 1100");
    await expect(page.getByTestId("puzzle-stats")).toHaveText("Solved 1 of 2 easy puzzles");
  });

  test("another checkmate counts too, but a wrong move first means it is not solved", async ({ page }) => {
    await openPuzzles(page);
    const sounds = () =>
      page.evaluate(() => (window.__eighthRankE2e?.soundsPlayed() ?? []).map((s) => s.kind));
    const before = (await sounds()).length;
    await expect.poll(() => wrongTint(page)).toEqual([]);
    await clickMove(page, "b1", "b7"); // not the move
    await expect(feedback(page)).toHaveText("That's not the move. Try again.");
    // The wrong-move sound, and no move sound: the rook goes back.
    await expect.poll(async () => (await sounds()).slice(before)).toEqual(["wrongMove"]);
    // The move's two squares stay tinted red, the rook back on b1.
    await expect.poll(() => wrongTint(page)).toEqual(["from b1", "to b7"]);
    await clickMove(page, "c1", "c8"); // Rc8# also mates
    await expect.poll(() => wrongTint(page)).toEqual([]); // gone with the next try
    await expect(feedback(page)).toHaveText("Done, but with a mistake: it does not count as solved.");
    await expect.poll(async () => (await sounds()).slice(before)).toEqual(["wrongMove", "checkmate"]);
    await expect(page.getByTestId("puzzle-stats")).toHaveText("Solved 0 of 2 easy puzzles");
  });

  test("with sounds switched off, a wrong move is silent", async ({ page }) => {
    await openApp(page);
    await page.getByRole("navigation", { name: "App" }).getByText("Settings").click();
    await page.getByLabel("Play sounds for moves").uncheck({ force: true });
    await page.getByRole("navigation", { name: "Main" }).getByText("Puzzles").click();
    await expect(feedback(page)).toHaveText("Your turn: find the best move for White.");
    await clickMove(page, "b1", "b7"); // not the move
    await expect(feedback(page)).toHaveText("That's not the move. Try again.");
    const sounds = await page.evaluate(() => window.__eighthRankE2e?.soundsPlayed() ?? []);
    expect(sounds.map((s) => s.kind)).not.toContain("wrongMove");
  });

  test("a longer lichess puzzle: the hint, your moves and the opponent's replies", async ({ page }) => {
    await openPuzzles(page);
    await clickMove(page, "b1", "b8"); // solve the first puzzle
    await page.getByRole("button", { name: "Next puzzle" }).click();
    // Lichess 00008: after 24...Bxg3, 25.Rxe7! wins.
    await expect(feedback(page)).toHaveText("Your turn: find the best move for White.");
    await page.getByRole("button", { name: "Hint" }).click();
    await expect(page.locator('[data-testid="board"] square.marked').filter({ visible: true })).toHaveCount(
      1,
    );
    await clickMove(page, "e6", "e7");
    await expect(feedback(page)).toHaveText("Correct! Keep going.");
    // The reply 25...Qb1+ comes by itself; then 26.Nc1 Qxc1+ 27.Qxc1.
    await expect(feedback(page)).toHaveText("Your turn: find the best move for White.");
    await clickMove(page, "b3", "c1");
    // Wait for the move to be taken first: "Your turn" is still showing from before it.
    await expect(feedback(page)).toHaveText("Correct! Keep going.");
    await expect(feedback(page)).toHaveText("Your turn: find the best move for White.");
    await clickMove(page, "h6", "c1");
    await expect(feedback(page)).toHaveText("Solved!");
  });

  test("the solution can be shown, and a finished puzzle can come back later", async ({ page }) => {
    await openPuzzles(page);
    await page.getByRole("button", { name: "Show solution" }).click();
    await expect(feedback(page)).toHaveText("Here is the solution.");
    await page.getByRole("button", { name: "Solve again later" }).click();
    await expect(page.getByRole("button", { name: "It will come back later" })).toBeDisabled();
  });

  test("a finished puzzle opens in Analysis with its solution; not before it is finished", async ({
    page,
  }) => {
    await openPuzzles(page);
    await expect(page.getByRole("button", { name: "Analyse" })).toHaveCount(0);
    await page.getByRole("button", { name: "Show solution" }).click();
    await page.getByRole("button", { name: "Analyse" }).click();
    await expect(page.getByRole("heading", { name: "Analysis" })).toBeVisible();
    // The mate in one: 1... a6 (the opponent's move), then Rb8#, shown at the mate.
    await expect(page.locator('[aria-label="Moves"]')).toContainText("a6");
    await expect(page.locator('[aria-label="Moves"] [data-current]')).toHaveText("Rb8#");
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "white");
  });

  test("the level changes the puzzles; a filter with no puzzle says so", async ({ page }) => {
    await openPuzzles(page);
    await page
      .locator("label")
      .filter({ hasText: /^Expert$/ })
      .click();
    await expect(feedback(page)).toHaveText("No puzzle matches these choices.");
    await page
      .locator("label")
      .filter({ hasText: /^Easy$/ })
      .click();
    await expect(feedback(page)).toHaveText("Your turn: find the best move for White.");
  });
});
