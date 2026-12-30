/**
 * Your mistakes become your puzzles, in a real browser: the review after a
 * game against the computer, saving its puzzles, and solving them in
 * Puzzles → My puzzles, with when each comes back.
 *
 * The review's engine here counts material two plies ahead
 * (src/test/e2e/materialEngine.ts): it sees a queen left to be taken. The
 * computer opponent plays its first legal move in UCI order.
 */
import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";
import { boardPlacement, clickMove, expectMoves, greenArrows, openApp, playMoves } from "./helpers";

/** White's queen on d4 is attacked by the pawn on e5 (move 3, White to move). */
const QUEEN_ATTACKED = "rnbqkbnr/pppp1ppp/8/4p3/3Q4/8/PPP1PPPP/RNB1KBNR w KQkq - 0 3";

const review = (page: Page) => page.getByRole("dialog", { name: "Review of your game" });
const feedback = (page: Page) => page.getByTestId("my-puzzle-feedback");
const tries = (page: Page) => page.evaluate(() => window.__eighthRankE2e?.myPuzzleTries() ?? []);

/** The learner leaves the queen on d4 with 3.Nc3??; the computer answers 3...a5; the learner resigns. */
async function blunderTheQueen(page: Page) {
  await page.evaluate((fen) => window.__eighthRankE2e?.startComputerGameFrom(fen, "white"), QUEEN_ATTACKED);
  await playMoves(page, [["b1", "c3"]]);
  await expectMoves(page, ["Nc3", "a5"]);
  await page.getByRole("button", { name: "Resign" }).click();
}

/** "11 Dec 2026" for today, as the puzzle's source says it. */
function today(): string {
  const d = new Date();
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
}

test.describe("your mistakes become your puzzles", () => {
  test("after the game the review shows the blunder; its puzzle is saved, solved after a wrong move, and comes back tomorrow", async ({
    page,
  }) => {
    await openApp(page);
    await blunderTheQueen(page);

    // The review opens by itself and finds the one turning point.
    await expect(review(page)).toBeVisible();
    await expect(review(page).getByTestId("game-review")).toHaveAttribute("data-phase", "ready");
    const moment = review(page).getByTestId("review-moment");
    await expect(moment).toHaveCount(1);
    await expect(moment).toContainText("3. Nc3??");
    await expect(moment).toContainText("Blunder");
    await expect(moment.getByTestId("review-explanation")).toHaveText(
      "Your queen on d4 can be taken for free. exd4 wins it.",
    );
    await expect(moment.getByTestId("mini-board")).toHaveAttribute("data-fen", QUEEN_ATTACKED);
    const tick = moment.getByRole("checkbox", { name: "Make a puzzle: Find a safe move" });
    await expect(tick).toBeChecked();
    await expect(review(page).getByText("Make puzzles from these?")).toBeVisible();
    // Unticked, there is nothing to save; ticked again, one puzzle.
    await tick.uncheck();
    await expect(review(page).getByRole("button", { name: "Save 0 puzzles" })).toBeDisabled();
    await tick.check();
    await review(page).getByRole("button", { name: "Save 1 puzzle" }).click();
    await expect(review(page).getByTestId("review-saved")).toHaveText(
      "1 puzzle saved. Find them in Puzzles → My puzzles.",
    );
    // The menu says one is due.
    await expect(page.getByTestId("nav-puzzles-due")).toHaveText("1");

    await review(page).getByRole("button", { name: "Open My puzzles" }).click();
    await expect(review(page)).toHaveCount(0);
    await expect(page.getByRole("tab", { name: /^My puzzles/ })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("my-puzzles-due")).toHaveText("1");
    await expect(page.getByTestId("my-puzzles-summary")).toHaveText("1 due today · 1 to learn · 0 learned");
    // The puzzle opens at once: where it came from, and what to find.
    await expect(page.getByTestId("my-puzzle-source")).toHaveText(
      `From your game of ${today()} against Stockfish 19 · Level 1, move 3.`,
    );
    await expect(page.getByRole("heading", { name: "Find a safe move" })).toBeVisible();
    await expect(feedback(page)).toHaveText("Your turn: find a safe move for White.");

    // The move played in the game is never the answer.
    await clickMove(page, "b1", "c3");
    await expect(feedback(page)).toHaveText("That is the move you played in the game. Try another one.");
    // A move off the list is checked by the engine: Qd1 is safe but a pawn worse than Qxe5+.
    await clickMove(page, "d4", "d1");
    await expect(feedback(page)).toHaveText("That's not it. Try again.");
    // Its two squares stay tinted red after the queen has gone back.
    const tint = () =>
      page
        .locator('[data-testid="board"] [data-mark="wrong-move"]')
        .evaluateAll((els) =>
          els.map((e) => `${e.getAttribute("data-end")} ${e.getAttribute("data-square")}`),
        );
    await expect.poll(tint).toEqual(["from d4", "to d1"]);
    // The hint marks the queen; Qxe5+ solves it.
    await page.getByRole("button", { name: "Hint" }).click();
    await expect(page.locator('[data-testid="board"] square.marked').filter({ visible: true })).toHaveCount(
      1,
    );
    await clickMove(page, "d4", "e5");
    await expect(feedback(page)).toHaveText("Solved, after a wrong move.");
    await expect.poll(tint).toEqual([]); // gone with the next try
    await expect(page.getByTestId("my-puzzle-explanation")).toHaveText(
      "In the game you played 3. Nc3. Your queen on d4 can be taken for free. exd4 wins it.",
    );
    // Missed: back tomorrow, from the start.
    await expect(page.getByTestId("my-puzzle-next")).toHaveText("It comes back tomorrow.");
    expect((await tries(page)).map((t) => t.result)).toEqual(["missed"]);
    await expect(page.getByTestId("my-puzzles-summary")).toHaveText(
      "Nothing due today · 1 to learn · 0 learned. The next one comes back tomorrow.",
    );
    await expect(page.getByTestId("my-puzzles-due")).toHaveCount(0);
    await expect(page.getByTestId("nav-puzzles-due")).toHaveCount(0);

    // See the game: the analysis board, at the move played.
    await page.getByRole("button", { name: "See the game" }).click();
    await expect(page.getByRole("heading", { name: "Analysis" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Nc3", exact: true })).toBeVisible();
  });

  test("a puzzle solved at the first try comes back later; practising one not due changes nothing", async ({
    page,
  }) => {
    await page.goto("/?mypuzzles=sample");
    await expect(page.getByTestId("engine-status")).toHaveText("Stockfish 19 ready");
    await expect(page.getByTestId("nav-puzzles-due")).toHaveText("1");
    await page.getByRole("navigation", { name: "Main" }).getByText("Puzzles").click();
    await page.getByRole("tab", { name: /^My puzzles/ }).click();
    // The knight fork, solved twice before: find the win.
    await expect(page.getByRole("heading", { name: "Find the win" })).toBeVisible();
    await expect(feedback(page)).toHaveText("Your turn: find the win for White.");
    await expect(page.getByTestId("my-puzzle-source")).toContainText(
      "against Stockfish 19 · Level 3, move 1.",
    );
    await clickMove(page, "b5", "c7");
    await expect(feedback(page)).toHaveText("Correct! Keep going.");
    // The king's reply is played for you.
    await expect(feedback(page)).toHaveText("Your turn: find the win for White.");
    await clickMove(page, "c7", "a8");
    await expect(feedback(page)).toHaveText("Solved at the first try!");
    // Third time in a row: back in 7 days.
    await expect(page.getByTestId("my-puzzle-next")).toHaveText(
      /^It comes back in 7 days \(\w{3} \d{1,2} \w{3}\)\.$/,
    );
    expect((await tries(page)).map((t) => t.result)).toEqual(["first_try"]);
    // Its game was not kept: the puzzle still is.
    await expect(page.getByRole("button", { name: "See the game" })).toHaveCount(0);
    await expect(page.getByText("Its game was deleted; the puzzle keeps its position.")).toBeVisible();

    // Every puzzle is listed with when it comes back.
    const list = page.getByRole("navigation", { name: "Your puzzles" }).getByRole("button");
    await expect(list).toHaveCount(3);
    await expect(list.nth(0)).toContainText("in 3 days");
    await expect(list.nth(1)).toContainText("in 7 days");
    await expect(list.nth(2)).toContainText("learned");
    // The mate in one is not due: practising it records nothing.
    await list.nth(0).click();
    await expect(page.getByText("Practice", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Find the checkmate" })).toBeVisible();
    await clickMove(page, "d1", "d8");
    await expect(feedback(page)).toHaveText("Solved at the first try!");
    await expect(page.getByTestId("my-puzzle-next")).toHaveText(
      /^Practice: it comes back in 3 days \(\w{3} \d{1,2} \w{3}\) all the same\.$/,
    );
    // Nor does practising the learned one, which does not come back.
    await list.nth(2).click();
    await clickMove(page, "f1", "c4");
    await expect(page.getByTestId("my-puzzle-next")).toHaveText("Practice: you have learned this one.");
    expect(await tries(page)).toHaveLength(1);
  });

  test("on a page left open since three days ago, the puzzle now due counts", async ({ page }) => {
    await page.clock.install();
    await page.goto("/?mypuzzles=sample");
    await expect(page.getByTestId("engine-status")).toHaveText("Stockfish 19 ready");
    await page.getByRole("navigation", { name: "Main" }).getByText("Puzzles").click();
    await page.getByRole("tab", { name: /^My puzzles/ }).click();
    const mate = page.getByRole("navigation", { name: "Your puzzles" }).getByRole("button").nth(1);
    await expect(mate).toContainText("in 3 days");
    await page.clock.fastForward(3 * 86_400_000);
    await mate.click();
    await expect(page.getByText("Due today", { exact: true })).toBeVisible();
    await clickMove(page, "d1", "d8");
    // Solved twice in a row: back in 3 days, from the day it was solved.
    await expect(page.getByTestId("my-puzzle-next")).toHaveText(
      /^It comes back in 3 days \(\w{3} \d{1,2} \w{3}\)\.$/,
    );
    expect((await tries(page)).map((t) => t.result)).toEqual(["first_try"]);
  });

  test("solved with a hint, it comes back tomorrow; the solution shown counts as missed", async ({
    page,
  }) => {
    await page.goto("/?mypuzzles=sample");
    await expect(page.getByTestId("engine-status")).toHaveText("Stockfish 19 ready");
    await page.getByRole("navigation", { name: "Main" }).getByText("Puzzles").click();
    await page.getByRole("tab", { name: /^My puzzles/ }).click();
    await expect(feedback(page)).toHaveText("Your turn: find the win for White.");
    await page.getByRole("button", { name: "Hint" }).click();
    await expect(page.locator('[data-testid="board"] square.marked').filter({ visible: true })).toHaveCount(
      1,
    );
    await expect(page.getByTestId("my-puzzle-hint")).toHaveText("Hint: move your knight");
    // The second step shows the move, as in the other puzzles.
    await page.getByRole("button", { name: "Show where" }).click();
    await expect(page.getByTestId("my-puzzle-hint")).toHaveText("Hint: Nc7+");
    await expect(greenArrows(page)).toHaveCount(1);
    await clickMove(page, "b5", "c7");
    // Wait for the move to be taken first: "Your turn" is still showing from before it.
    await expect(feedback(page)).toHaveText("Correct! Keep going.");
    await expect(feedback(page)).toHaveText("Your turn: find the win for White.");
    await clickMove(page, "c7", "a8");
    await expect(feedback(page)).toHaveText("Solved, with a hint.");
    await expect(page.getByTestId("my-puzzle-next")).toHaveText("It comes back tomorrow.");
    expect((await tries(page)).map((t) => t.result)).toEqual(["with_hint"]);
  });

  test("showing the solution plays it out, and the puzzle comes back tomorrow", async ({ page }) => {
    await page.goto("/?mypuzzles=sample");
    await expect(page.getByTestId("engine-status")).toHaveText("Stockfish 19 ready");
    await page.getByRole("navigation", { name: "Main" }).getByText("Puzzles").click();
    await page.getByRole("tab", { name: /^My puzzles/ }).click();
    await expect(feedback(page)).toHaveText("Your turn: find the win for White.");
    await page.getByRole("button", { name: "Solution" }).click();
    await expect(feedback(page)).toHaveText("Here is the solution.");
    // The board stays at the puzzle's position; → steps through 1.Nc7+ Kd7 2.Nxa8 (by hand).
    const shown = page.getByRole("list", { name: "Moves" }).locator("[data-current]");
    await expect(shown).toHaveCount(0);
    await expect.poll(() => boardPlacement(page)).toBe("r3k3/6pp/8/1N6/8/8/6PP/4K3");
    await page.keyboard.press("ArrowRight");
    await expect(shown).toHaveText("Nc7+");
    await expect.poll(() => boardPlacement(page)).toBe("r3k3/2N3pp/8/8/8/8/6PP/4K3");
    await page.getByRole("button", { name: "Last move" }).click();
    await expect(shown).toHaveText("Nxa8");
    await expect.poll(() => boardPlacement(page)).toBe("N7/3k2pp/8/8/8/8/6PP/4K3");
    await expect(page.getByTestId("my-puzzle-next")).toHaveText("It comes back tomorrow.");
    expect((await tries(page)).map((t) => t.result)).toEqual(["missed"]);
    // A puzzle can be removed for good.
    await page.getByRole("button", { name: "Remove this puzzle" }).click();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(page.getByRole("navigation", { name: "Your puzzles" }).getByRole("button")).toHaveCount(2);
  });

  test("with the review switched off it waits for 'Review this game'; a game without mistakes has none", async ({
    page,
  }) => {
    await openApp(page);
    await page.getByRole("navigation", { name: "App" }).getByText("Settings").click();
    await page.getByLabel("Offer a review after every game against the computer").uncheck({ force: true });
    await page.getByRole("navigation", { name: "Main" }).getByText("Play").click();
    await page.getByRole("button", { name: "Play the computer" }).click();
    const dialog = page.getByRole("dialog", { name: "Play the computer" });
    await dialog.getByText("White", { exact: true }).click();
    await dialog.getByRole("button", { name: "Start game" }).click();
    await expect(dialog).toBeHidden();
    await playMoves(page, [["e2", "e4"]]);
    await expectMoves(page, ["e4", "a5"]);
    await page.getByRole("button", { name: "Resign" }).click();
    const card = page.getByRole("alertdialog");
    await expect(card).toBeVisible();
    await expect(review(page)).toHaveCount(0);
    await card.getByRole("button", { name: "Review this game" }).click();
    await expect(page.getByTestId("review-none")).toHaveText(
      "No turning points: none of your moves was a clear mistake. Well played!",
    );
    // The same switch is in the review.
    await expect(
      review(page).getByLabel("Offer this after every game against the computer"),
    ).not.toBeChecked();
    await review(page).getByRole("button", { name: "Close" }).click();
    await expect(review(page)).toHaveCount(0);
  });

  test("a puzzle stays when its game is deleted", async ({ page }) => {
    await openApp(page);
    await blunderTheQueen(page);
    await review(page).getByRole("button", { name: "Save 1 puzzle" }).click();
    await expect(review(page).getByTestId("review-saved")).toBeVisible();
    await review(page).getByRole("button", { name: "Close" }).click();
    // Delete the game on the Games page.
    await page.getByRole("navigation", { name: "Main" }).getByText("Games").click();
    await page.getByRole("button", { name: /^Delete the game/ }).click();
    await page
      .getByRole("dialog", { name: "Delete this game?" })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(page.getByRole("button", { name: /^Delete the game/ })).toHaveCount(0);
    // The puzzle is there, and says its game is gone once solved.
    await page.getByRole("navigation", { name: "Main" }).getByText("Puzzles").click();
    await page.getByRole("tab", { name: /^My puzzles/ }).click();
    await expect(page.getByTestId("my-puzzle-source")).toHaveText(
      `From your game of ${today()} against Stockfish 19 · Level 1, move 3.`,
    );
    await clickMove(page, "d4", "e5");
    await expect(feedback(page)).toHaveText("Solved at the first try!");
    await expect(page.getByText("Its game was deleted; the puzzle keeps its position.")).toBeVisible();
    await expect(page.getByRole("button", { name: "See the game" })).toHaveCount(0);
  });
});
