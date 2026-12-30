import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";
import { boardPlacement, clickMove, greenArrows, openApp, squaresMarked } from "./helpers";

const feedback = (page: Page) => page.getByTestId("puzzle-feedback");
/** The squares tinted red after a wrong move, "from" or "to" and the square. */
const wrongTint = (page: Page) =>
  page
    .locator('[data-testid="board"] [data-mark="wrong-move"]')
    .evaluateAll((els) => els.map((e) => `${e.getAttribute("data-end")} ${e.getAttribute("data-square")}`));

/** The move list of a finished puzzle, and the move the board shows. */
const moveList = (page: Page) => page.getByRole("list", { name: "Moves" });
const shownMove = (page: Page) => moveList(page).locator("[data-current]");
const hint = (page: Page) => page.getByTestId("puzzle-hint");

/**
 * Lichess 00008 (src/test/e2e/puzzleFixtures.ts), worked out by hand from its
 * moves: 24…Bxg3 25.Rxe7 Qb1+ 26.Nc1 Qxc1+ 27.Qxc1.
 */
const LICHESS_00008 = {
  Bxg3: "r6k/pp2r2p/4Rp1Q/3p4/8/1N1P2b1/PqP3PP/7K",
  Rxe7: "r6k/pp2R2p/5p1Q/3p4/8/1N1P2b1/PqP3PP/7K",
  Qb1: "r6k/pp2R2p/5p1Q/3p4/8/1N1P2b1/P1P3PP/1q5K",
  Qxc1: "r6k/pp2R2p/5p1Q/3p4/8/3P2b1/P1P3PP/2q4K",
  end: "r6k/pp2R2p/5p2/3p4/8/3P2b1/P1P3PP/2Q4K",
};

async function openPuzzles(page: Page) {
  await openApp(page);
  await page.getByRole("navigation", { name: "Main" }).getByText("Puzzles").click();
  await expect(page.getByRole("tab", { name: "Puzzles", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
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

  test("a longer lichess puzzle: the hint in two steps on every move to find, the opponent's replies", async ({
    page,
  }) => {
    await openPuzzles(page);
    await clickMove(page, "b1", "b8"); // solve the first puzzle
    await page.getByRole("button", { name: "Next puzzle" }).click();
    // Lichess 00008: after 24...Bxg3, 25.Rxe7! wins.
    await expect(feedback(page)).toHaveText("Your turn: find the best move for White.");
    // First the piece to move, then where it goes (a green arrow), as against the computer.
    await page.getByRole("button", { name: "Hint" }).click();
    await expect.poll(() => squaresMarked(page, "marked")).toEqual(["e6"]);
    await expect(hint(page)).toHaveText("Hint: move your rook");
    await expect(greenArrows(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Show where" }).click();
    await expect(hint(page)).toHaveText("Hint: Rxe7");
    await expect(greenArrows(page)).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Show where" })).toBeDisabled();
    await clickMove(page, "e6", "e7");
    await expect(feedback(page)).toHaveText("Correct! Keep going.");
    await expect(hint(page)).toHaveCount(0);
    await expect(greenArrows(page)).toHaveCount(0);
    await expect.poll(() => squaresMarked(page, "marked")).toEqual([]);
    // The reply 25...Qb1+ comes by itself; then 26.Nc1 Qxc1+ 27.Qxc1.
    await expect(feedback(page)).toHaveText("Your turn: find the best move for White.");
    // The next move to find: the hint again, from its first step.
    await page.getByRole("button", { name: "Hint" }).click();
    await expect.poll(() => squaresMarked(page, "marked")).toEqual(["b3"]);
    await expect(hint(page)).toHaveText("Hint: move your knight");
    await page.getByRole("button", { name: "Show where" }).click();
    await expect(hint(page)).toHaveText("Hint: Nc1");
    await expect(greenArrows(page)).toHaveCount(1);
    await clickMove(page, "b3", "c1");
    // Wait for the move to be taken first: "Your turn" is still showing from before it.
    await expect(feedback(page)).toHaveText("Correct! Keep going.");
    await expect(feedback(page)).toHaveText("Your turn: find the best move for White.");
    await page.getByRole("button", { name: "Hint" }).click();
    await expect(hint(page)).toHaveText("Hint: move your queen");
    await clickMove(page, "h6", "c1");
    await expect(feedback(page)).toHaveText("Solved!");
    // With hints it still counts as solved, as on lichess (Learn's rounds want the first try).
    await expect(page.getByTestId("puzzle-stats")).toHaveText("Solved 2 of 2 easy puzzles");
  });

  test("solved: the moves stay listed, and Back or ← steps back through them", async ({ page }) => {
    await openPuzzles(page);
    // While it is played: no list (it would give the solution away).
    await expect(moveList(page)).toHaveCount(0);
    await clickMove(page, "b1", "b8"); // 2.Rb8#
    await expect(feedback(page)).toHaveText("Solved!");
    await expect(shownMove(page)).toHaveText("Rb8#");
    // By hand from 6k1/p4ppp/8/8/8/8/5PPP/1RR3K1 b: 1…a6 2.Rb8#.
    await expect.poll(() => boardPlacement(page)).toBe("1R4k1/5ppp/p7/8/8/8/5PPP/2R3K1");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(shownMove(page)).toHaveText("a6");
    await expect.poll(() => boardPlacement(page)).toBe("6k1/5ppp/p7/8/8/8/5PPP/1RR3K1");
    await page.keyboard.press("ArrowLeft");
    await expect(shownMove(page)).toHaveCount(0);
    await expect.poll(() => boardPlacement(page)).toBe("6k1/p4ppp/8/8/8/8/5PPP/1RR3K1");
    await page.keyboard.press("End");
    await expect(shownMove(page)).toHaveText("Rb8#");
    await expect.poll(() => boardPlacement(page)).toBe("1R4k1/5ppp/p7/8/8/8/5PPP/2R3K1");
  });

  test("Solution: the board stays at the move to find, and the solution is stepped through", async ({
    page,
  }) => {
    await openPuzzles(page);
    await clickMove(page, "b1", "b8"); // solve the first puzzle
    await page.getByRole("button", { name: "Next puzzle" }).click();
    await expect(feedback(page)).toHaveText("Your turn: find the best move for White.");
    await expect.poll(() => boardPlacement(page)).toBe(LICHESS_00008.Bxg3);
    await page.getByRole("button", { name: "Solution" }).click();
    await expect(feedback(page)).toHaveText("Here is the solution.");
    await expect(moveList(page).locator("[data-ply]")).toHaveText([
      "Bxg3",
      "Rxe7",
      "Qb1+",
      "Nc1",
      "Qxc1+",
      "Qxc1",
    ]);
    await expect(shownMove(page)).toHaveText("Bxg3");
    await expect.poll(() => boardPlacement(page)).toBe(LICHESS_00008.Bxg3);
    // Forward, one move at a time.
    await page.getByRole("button", { name: "Forward" }).click();
    await expect(shownMove(page)).toHaveText("Rxe7");
    await expect.poll(() => boardPlacement(page)).toBe(LICHESS_00008.Rxe7);
    await expect.poll(() => squaresMarked(page, "last-move")).toEqual(["e6", "e7"]);
    await page.keyboard.press("ArrowRight");
    await expect(shownMove(page)).toHaveText("Qb1+");
    await expect.poll(() => boardPlacement(page)).toBe(LICHESS_00008.Qb1);
    await expect.poll(() => squaresMarked(page, "check")).toEqual(["h1"]); // the king on h1 in check
    // Back.
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(shownMove(page)).toHaveText("Rxe7");
    await expect.poll(() => boardPlacement(page)).toBe(LICHESS_00008.Rxe7);
    await page.keyboard.press("ArrowLeft");
    await expect(shownMove(page)).toHaveText("Bxg3");
    await expect.poll(() => boardPlacement(page)).toBe(LICHESS_00008.Bxg3);
    // A click on a move jumps there; Last move to the end.
    await moveList(page).getByRole("button", { name: "Qxc1+", exact: true }).click();
    await expect(shownMove(page)).toHaveText("Qxc1+");
    await expect.poll(() => boardPlacement(page)).toBe(LICHESS_00008.Qxc1);
    await page.getByRole("button", { name: "Last move" }).click();
    await expect(shownMove(page)).toHaveText("Qxc1");
    await expect.poll(() => boardPlacement(page)).toBe(LICHESS_00008.end);
    await expect(page.getByRole("button", { name: "Forward" })).toBeDisabled();
  });

  test("the solution can be shown, and a finished puzzle can come back later", async ({ page }) => {
    await openPuzzles(page);
    await page.getByRole("button", { name: "Solution" }).click();
    await expect(feedback(page)).toHaveText("Here is the solution.");
    await page.getByRole("button", { name: "Solve again later" }).click();
    await expect(page.getByRole("button", { name: "It will come back later" })).toBeDisabled();
  });

  test("a finished puzzle opens in Analysis with its solution; not before it is finished", async ({
    page,
  }) => {
    await openPuzzles(page);
    await expect(page.getByRole("button", { name: "Analyse" })).toHaveCount(0);
    await page.getByRole("button", { name: "Solution" }).click();
    await page.getByRole("button", { name: "Analyse" }).click();
    await expect(page.getByRole("heading", { name: "Analysis" })).toBeVisible();
    // The mate in one: 1... a6 (the opponent's move), then Rb8#, shown at the mate.
    await expect(page.locator('[aria-label="Moves"]')).toContainText("a6");
    // By its name: its mark (★ …) may already be shown next to it (#92).
    await expect(page.locator('[aria-label="Moves"] [data-current]')).toHaveAccessibleName("Rb8#");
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

  test("the choices stay: after another tab, another page and a restart", async ({ page }) => {
    const main = page.getByRole("navigation", { name: "Main" });
    const phase = page.getByRole("combobox", { name: "Phase" });
    const theme = page.getByRole("combobox", { name: "Theme" });
    await openPuzzles(page);
    await expect(page.getByRole("radio", { name: "Easy" })).toBeChecked();
    // The set of the tests: the mate in one is an endgame, the other puzzle a middlegame.
    await expect(page.getByText("Puzzle twoMates")).toBeVisible();
    await phase.click();
    await page.getByRole("option", { name: "Middlegame" }).click();
    await expect(page.getByText("Puzzle 00008")).toBeVisible();

    await page.getByRole("tab", { name: "My puzzles" }).click();
    await expect(phase).toHaveCount(0);
    await page.getByRole("tab", { name: "Puzzles", exact: true }).click();
    await expect(page.getByText("Puzzle 00008")).toBeVisible();
    await expect(phase).toHaveValue("Middlegame");

    await main.getByText("Play", { exact: true }).click();
    await expect(phase).toHaveCount(0);
    await main.getByText("Puzzles").click();
    await expect(page.getByText("Puzzle 00008")).toBeVisible();

    await page.reload();
    await main.getByText("Puzzles").click();
    await expect(page.getByText("Puzzle 00008")).toBeVisible();
    await expect(phase).toHaveValue("Middlegame");

    // No middlegame is a mate in one here, and the page says so. After a restart it does
    // not begin empty: the level stays, and any phase and theme will do.
    await theme.click();
    await page.getByRole("option", { name: "Mate in 1 (1)" }).click();
    await expect(feedback(page)).toHaveText("No puzzle matches these choices.");
    await expect(theme).toHaveValue("Mate in 1 (1)");
    await page.reload();
    await main.getByText("Puzzles").click();
    await expect(feedback(page)).toHaveText("Your turn: find the best move for White.");
    await expect(phase).toHaveValue("");
    await expect(theme).toHaveValue("");
    await page
      .locator("label")
      .filter({ hasText: /^Hard$/ })
      .click();
    await page.reload();
    await main.getByText("Puzzles").click();
    await expect(page.getByRole("radio", { name: "Hard" })).toBeChecked();
  });
});
