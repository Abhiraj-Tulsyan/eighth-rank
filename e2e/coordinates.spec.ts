import { expect, test } from "./fixtures";
import { coordinateProblems, openApp } from "./helpers";

/**
 * The letters and numbers at the edge of the board (chessground's, corrected in src/app/global.css):
 * each stands in its own file or rank and can be read, from both sides, on small boards and big ones.
 */
for (const [width, height] of [
  [900, 600],
  [960, 1000],
  [1024, 768],
  [1440, 900],
] as const)
  test(`every letter and number of the board is in its place and can be read at ${width}×${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await openApp(page);
    const board = page.getByTestId("board");
    expect(await coordinateProblems(page)).toEqual([]);
    await page.getByRole("button", { name: "Flip board" }).click();
    await expect(board).toHaveAttribute("data-orientation", "black");
    expect(await coordinateProblems(page)).toEqual([]);
    // The puzzle editor draws its own board.
    await page.getByRole("link", { name: "Puzzles", exact: true }).click();
    await page.getByRole("tab", { name: "Made by you" }).click();
    await page.getByRole("button", { name: "New puzzle" }).click();
    await expect(page.getByTestId("editor-tools")).toBeVisible();
    expect(await coordinateProblems(page)).toEqual([]);
  });
