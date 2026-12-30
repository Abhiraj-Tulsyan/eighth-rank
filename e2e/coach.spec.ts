import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";
import { clickMove, expectMoves, openAnalysisLoadDialog, openApp, playMoves } from "./helpers";

/**
 * The safety view and the coach, in a real browser. The engine here is the
 * test engine: it scores by material and its first choice is the first legal
 * move in UCI order, so its lines are known in advance.
 */

/** The red rings on pieces that can be taken for free, by square. */
const marks = (page: Page) => page.locator('[data-testid="board"] svg.cg-custom-svgs [data-safety="free"]');
/** Arrows in the safety view's red (chessground's "red" brush). */
const threatArrows = (page: Page) =>
  page.locator('[data-testid="board"] svg.cg-shapes line[stroke="#882020"]');
const safetySwitch = (page: Page) => page.getByRole("button", { name: "Safety view" });

async function fromPosition(page: Page, fen: string, color: "white" | "black" = "white") {
  await page.evaluate((arg) => window.__eighthRankE2e?.startComputerGameFrom(arg.fen, arg.color), {
    fen,
    color,
  });
}

test.describe("safety view", () => {
  // White to move: Black threatens Ra1# (the back rank) and Rxe4 (the knight has no defender).
  const THREATENED = "r3r1k1/5ppp/8/8/4N3/8/5PPP/6K1 w - - 0 1";

  test("is off at first, one click away next to the board, and marks free pieces and threats", async ({
    page,
  }) => {
    await openApp(page);
    // Not on the free board.
    await expect(safetySwitch(page)).toHaveCount(0);
    await fromPosition(page, THREATENED);
    await expect(safetySwitch(page)).toHaveAttribute("aria-pressed", "false");
    await expect(marks(page)).toHaveCount(0);
    await expect(threatArrows(page)).toHaveCount(0);

    await safetySwitch(page).click();
    await expect(safetySwitch(page)).toHaveAttribute("aria-pressed", "true");
    // Its tip says what a click does now, never something that reads like the state.
    await safetySwitch(page).hover();
    await expect(page.getByText("Turn the safety view off")).toBeVisible();
    await expect(marks(page)).toHaveCount(1);
    await expect(marks(page)).toHaveAttribute("data-square", "e4");
    // Two red arrows: Ra1 (mate) and Rxe4.
    await expect(threatArrows(page)).toHaveCount(2);

    // After Nc3 the computer gives check (Ra1+): you cannot pass while in check, so nothing is shown.
    await playMoves(page, [["e4", "c3"]]);
    await expectMoves(page, ["Nc3", "Ra1+"]);
    await expect(marks(page)).toHaveCount(0);
    await expect(threatArrows(page)).toHaveCount(0);

    await safetySwitch(page).click();
    await expect(safetySwitch(page)).toHaveAttribute("aria-pressed", "false");
    await expect(threatArrows(page)).toHaveCount(0);
  });

  test("is remembered: the analysis board shows it too, and the game still has it on", async ({ page }) => {
    await openApp(page);
    await fromPosition(page, THREATENED);
    await safetySwitch(page).click();
    await expect(marks(page)).toHaveCount(1);

    await page.getByRole("navigation", { name: "Main" }).getByText("Analysis").click();
    await expect(page.getByRole("heading", { name: "Analysis" })).toBeVisible();
    await expect(safetySwitch(page)).toHaveAttribute("aria-pressed", "true");

    await page.getByRole("navigation", { name: "Main" }).getByText("Play").click();
    await expect(safetySwitch(page)).toHaveAttribute("aria-pressed", "true");
    await expect(marks(page)).toHaveCount(1);
  });

  test("on the analysis board it looks after the side at the bottom", async ({ page }) => {
    await openApp(page);
    await page.getByRole("navigation", { name: "Main" }).getByText("Analysis").click();
    const dialog = await openAnalysisLoadDialog(page);
    await dialog.getByLabel("FEN or PGN").fill(THREATENED);
    await dialog.getByRole("button", { name: "Load" }).click();
    await expect(dialog).toBeHidden();
    await safetySwitch(page).click();
    await expect(marks(page)).toHaveAttribute("data-square", "e4");
    await expect(threatArrows(page)).toHaveCount(2);
    // Seen from Black, nothing of Black's is in danger.
    await page.getByRole("button", { name: "Flip board" }).click();
    await expect(marks(page)).toHaveCount(0);
    await expect(threatArrows(page)).toHaveCount(0);
  });
});

test.describe("coach", () => {
  // White: Kh1, Qd4. Black: Kg8, Ra8. The test engine's first choice is Qa1 (+4.0).
  const FEN = "r5k1/8/8/8/3Q4/8/8/7K w - - 0 1";
  const SENTENCE = "Your queen on a7 can be taken for free. Rxa7 wins it.";

  test("says why a move was a blunder, under its row in the move list", async ({ page }) => {
    await openApp(page);
    await fromPosition(page, FEN);
    await expect(page.getByTestId("eval-bar")).toHaveAttribute("aria-valuetext", "+4.0");
    await playMoves(page, [["d4", "a7"]]); // Qa7?? Rxa7
    await expectMoves(page, ["Qa7", "Rxa7"]);
    const coach = page.getByTestId("coach");
    await expect(coach).toHaveText(SENTENCE);
    // Under the row that says "Blunder".
    const row = page.getByRole("list", { name: "Moves" }).getByRole("listitem").first();
    await expect(row.getByTestId("move-quality-word")).toHaveText("Blunder");
    await expect(row.getByTestId("coach")).toHaveText(SENTENCE);
    const word = await row.getByTestId("move-quality-word").boundingBox();
    const sentence = await coach.boundingBox();
    if (!word || !sentence) throw new Error("the mark or the sentence is not visible");
    expect(sentence.y).toBeGreaterThan(word.y + word.height - 1);
  });

  test("says nothing about a good move, and goes with the move feedback switch", async ({ page }) => {
    await openApp(page);
    await fromPosition(page, FEN);
    await expect(page.getByTestId("eval-bar")).toHaveAttribute("aria-valuetext", "+4.0");
    await playMoves(page, [["d4", "a1"]]); // the engine's own move
    await expect(page.getByTestId("move-quality-word")).toHaveText("Best");
    await expect(page.getByTestId("coach")).toHaveCount(0);

    await page.getByRole("button", { name: "Take back" }).click();
    await expectMoves(page, []);
    await playMoves(page, [["d4", "a7"]]);
    await expect(page.getByTestId("coach")).toHaveText(SENTENCE);
    await page.getByRole("button", { name: "View settings" }).click();
    await page.getByLabel("Move feedback").uncheck({ force: true });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("coach")).toHaveCount(0);
  });

  test("on the analysis board, right after the move looked at", async ({ page }) => {
    await openApp(page);
    await page.getByRole("navigation", { name: "Main" }).getByText("Analysis").click();
    const dialog = await openAnalysisLoadDialog(page);
    await dialog.getByLabel("FEN or PGN").fill(FEN);
    await dialog.getByRole("button", { name: "Load" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("eval-bar")).toHaveAttribute("aria-valuetext", "+4.0");
    await clickMove(page, "d4", "a7");
    await expect(page.getByTestId("coach")).toHaveText(SENTENCE);
    await expect(page.locator('[aria-label="Moves"] [data-testid="move-quality"]')).toHaveAttribute(
      "data-quality",
      "blunder",
    );
    // "Your" is the side at the bottom of the board; for the other side's move it says whose (#180).
    await page.getByRole("button", { name: "Flip board" }).click();
    await expect(page.getByTestId("coach")).toHaveText(`For White: ${SENTENCE}`);
    await page.getByRole("button", { name: "Flip board" }).click();
    await expect(page.getByTestId("coach")).toHaveText(SENTENCE);
    // Back at the start no move is looked at, so there is no sentence.
    await page.getByRole("button", { name: "First move" }).click();
    await expect(page.getByTestId("coach")).toHaveCount(0);
  });
});
