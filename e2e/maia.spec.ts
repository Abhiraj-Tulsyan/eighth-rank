import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";
import {
  clickMove,
  closeReview,
  expectMoves,
  likeliestDraws,
  moves as movesOf,
  openApp,
  playMoves,
} from "./helpers";

/**
 * Maia, the human-like opponent. In the test app (installMocks.ts) 60 of 100 people play the last
 * legal move, 25 the one before it and 15 the third last; the test Stockfish always plays the
 * first one, so a move shows who made it. Maia draws its moves: here every draw is the likeliest.
 */
test.beforeEach(({ page }) => likeliestDraws(page));

const dialogOf = (page: Page) => page.getByRole("dialog", { name: "Play the computer" });
const mainMenu = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Main" }).getByText(name, { exact: true }).click();

/** Opens the new-game screen once it has stopped moving. */
async function newGame(page: Page) {
  const leave = page.getByRole("button", { name: "New game", exact: true });
  if (await leave.isVisible()) await leave.click();
  await page.getByRole("button", { name: "Play the computer" }).click();
  await expect(dialogOf(page)).toHaveCSS("opacity", "1");
  return dialogOf(page);
}

/** Starts a game against Maia; `steps` of 200 up from 600. */
async function playMaia(page: Page, steps: number, side: "White" | "Black" = "White") {
  const dialog = await newGame(page);
  await dialog.getByText(side, { exact: true }).click();
  await dialog.getByText("Maia", { exact: true }).click();
  await dialog.getByRole("slider", { name: "Maia's rating" }).focus();
  await page.keyboard.press("Home");
  for (let i = 0; i < steps; i++) await page.keyboard.press("ArrowRight");
  await expect(dialog.getByTestId("level-description")).toHaveText(String(600 + 200 * steps));
  await dialog.getByRole("button", { name: "Start game" }).click();
  await expect(dialog).toBeHidden();
}

test.describe("a game against Maia", () => {
  test("Stockfish the first time; then the opponent, its rating and the level are remembered", async ({
    page,
  }) => {
    await openApp(page);
    const dialog = await newGame(page);
    const opponent = (name: string) => dialog.getByRole("radio", { name, exact: true });
    await expect(opponent("Stockfish")).toBeChecked();
    await expect(dialog.getByTestId("level-description")).toHaveText("3 · Casual (~1200)");
    await dialog.getByText("Maia", { exact: true }).click();
    await expect(dialog.getByTestId("opponent-description")).toContainText("Plays like people");
    await expect(dialog.getByTestId("level-description")).toHaveText("1000");
    // Its ends: 600 and 2600.
    await dialog.getByRole("slider").focus();
    await page.keyboard.press("End");
    await expect(dialog.getByTestId("level-description")).toHaveText("2600");
    await page.keyboard.press("ArrowRight");
    await expect(dialog.getByTestId("level-description")).toHaveText("2600");
    await page.keyboard.press("ArrowLeft");
    await expect(dialog.getByTestId("level-description")).toHaveText("2400");
    // Cancelled: nothing is remembered and no game starts.
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await newGame(page);
    await expect(opponent("Stockfish")).toBeChecked();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();

    await playMaia(page, 4);
    await page.reload();
    await newGame(page);
    await expect(opponent("Maia")).toBeChecked();
    await expect(dialog.getByTestId("level-description")).toHaveText("1400");
    await dialog.getByText("Stockfish", { exact: true }).click();
    await expect(dialog.getByTestId("level-description")).toHaveText("3 · Casual (~1200)");
  });

  test("Maia moves, its name is on the board, and Stockfish still judges and hints", async ({ page }) => {
    await openApp(page);
    await playMaia(page, 0);
    await expect(page.getByTestId("players")).toHaveText(/^You\s*vs\s*Maia 600$/);
    await expect(page.getByTestId("eval-bar")).toBeVisible();
    await clickMove(page, "e2", "e4");
    await expectMoves(page, ["e4", "Nh6"]); // Stockfish would play a5
    await playMoves(page, [["d2", "d4"]]);
    await expectMoves(page, ["e4", "Nh6", "d4", "Rg8"]);
    await page.getByRole("button", { name: "Hint" }).click();
    await expect(page.getByTestId("hint")).toContainText("Hint: move your");
    // Taking back takes both moves back; the game goes on with Maia.
    await page.getByRole("button", { name: "Take back" }).click();
    await expectMoves(page, ["e4", "Nh6"]);
    await playMoves(page, [["g1", "f3"]]);
    await expectMoves(page, ["e4", "Nh6", "Nf3", "Rg8"]);
  });

  test("resigned: Maia has won; Play again is against Maia", async ({ page }) => {
    await openApp(page);
    await playMaia(page, 10);
    await playMoves(page, [["e2", "e4"]]);
    await expectMoves(page, ["e4", "Nh6"]);
    await page.getByRole("button", { name: "Resign" }).click();
    await closeReview(page);
    const card = page.getByRole("alertdialog");
    await expect(card).toContainText("Maia 2600 won");
    await card.getByRole("button", { name: "Play again" }).click();
    await expect(page.getByTestId("players")).toContainText("Maia 2600");
    await playMoves(page, [["d2", "d4"]]);
    await expectMoves(page, ["d4", "Nh6"]);
  });

  test("Games keeps it as a Maia game and goes on with Maia, after a Stockfish game too", async ({
    page,
  }) => {
    await openApp(page);
    await playMaia(page, 2);
    await playMoves(page, [["e2", "e4"]]);
    await expectMoves(page, ["e4", "Nh6"]);
    // Another game, against Stockfish.
    const dialog = await newGame(page);
    await dialog.getByText("Stockfish", { exact: true }).click();
    await dialog.getByRole("button", { name: "Start game" }).click();
    await expect(dialog).toBeHidden();
    await playMoves(page, [["e2", "e4"]]);
    await expectMoves(page, ["e4", "a5"]);

    await mainMenu(page, "Games");
    const row = page.getByRole("row").filter({ hasText: "Maia 1000" });
    await expect(row).toHaveCount(1);
    await expect(page.getByRole("row").filter({ hasText: "Stockfish 19 · Level 3" })).toHaveCount(1);
    await row.getByRole("button", { name: /Continue/ }).click();
    await expect(page.getByTestId("players")).toHaveText(/^You\s*vs\s*Maia 1000$/);
    await expectMoves(page, ["e4", "Nh6"]);
    await playMoves(page, [["d2", "d4"]]);
    await expectMoves(page, ["e4", "Nh6", "d4", "Rg8"]);
  });

  test("Analyse on a Maia game: Stockfish's lines", async ({ page }) => {
    await openApp(page);
    await playMaia(page, 2);
    await playMoves(page, [["e2", "e4"]]);
    await expectMoves(page, ["e4", "Nh6"]);
    await mainMenu(page, "Games");
    const row = page.getByRole("row").filter({ hasText: "Maia 1000" });
    await row.getByRole("button", { name: "Analyse" }).click();
    await expect(page.getByTestId("engine-line")).toHaveCount(3);
    await expect(page.locator('[aria-label="Moves"]')).toContainText("Nh6");
  });

  test("its file missing: the page says what to do, and Stockfish never moves for it", async ({ page }) => {
    await openApp(page, "/?maia=missing");
    await playMaia(page, 2);
    await playMoves(page, [["e2", "e4"]]);
    const alert = page.getByRole("alert", { name: "The computer could not move" });
    await expect(alert).toContainText("Maia's file cannot be read. Install 8th Rank again.");
    await expect(page.getByText(/could not move/i)).toHaveCount(1);
    await expect(page.getByTestId("eval-bar")).toBeVisible();
    await expectMoves(page, ["e4"]);
    await page.getByRole("button", { name: "Take back" }).click();
    await expect(alert).toHaveCount(0);
    // A game against Stockfish still works.
    const dialog = await newGame(page);
    await dialog.getByText("Stockfish", { exact: true }).click();
    await dialog.getByRole("button", { name: "Start game" }).click();
    await expect(dialog).toBeHidden();
    await playMoves(page, [["e2", "e4"]]);
    await expectMoves(page, ["e4", "a5"]);
  });

  test("you play Black: the board is turned and Maia moves first", async ({ page }) => {
    await openApp(page);
    await playMaia(page, 2, "Black");
    await expect(page.locator(".cg-wrap.orientation-black")).toBeVisible();
    await expectMoves(page, ["h4"]); // the last legal move; Stockfish would play a3
    await expect(page.getByTestId("game-status")).toContainText("Your move");
    await playMoves(page, [["e7", "e5"]]);
    await expect.poll(async () => (await movesOf(page)).length).toBe(3);
  });

  test("you play Black and Maia's file is missing: the reason, once, and no move by anyone", async ({
    page,
  }) => {
    await openApp(page, "/?maia=missing");
    await playMaia(page, 2, "Black");
    await expect(page.getByRole("alert", { name: "The computer could not move" })).toContainText(
      "Maia's file cannot be read. Install 8th Rank again.",
    );
    await expect(page.getByText(/could not move/i)).toHaveCount(1);
    await expect(page.getByTestId("eval-bar")).toBeVisible(); // Stockfish is there, and does not step in
    await expectMoves(page, []);
    await expect(page.getByRole("button", { name: "Take back" })).toBeDisabled();
  });

  test("Stockfish missing: Maia still plays, and a hint says why there is none", async ({ page }) => {
    await page.goto("/?engine=missing");
    await playMaia(page, 2);
    await playMoves(page, [["e2", "e4"]]);
    await expectMoves(page, ["e4", "Nh6"]);
    await page.getByRole("button", { name: "Hint" }).click();
    await expect(page.getByTestId("hint")).toHaveText(
      "The analysis engine could not start: could not start the engine: engine program not found: /opt/8th-rank/stockfish",
    );
  });

  test("blindfold: Maia's moves are said, under its name", async ({ page }) => {
    await openApp(page);
    await playMaia(page, 2);
    await page.getByRole("button", { name: "Blindfold" }).click();
    const box = page.getByRole("textbox", { name: "Your move" });
    await box.fill("pawn e four");
    await box.press("Enter");
    await expect(page.getByTestId("blindfold-mover")).toHaveText("Maia 1000 played");
    await expect
      .poll(() => page.evaluate(() => window.__eighthRankE2e?.spoken() ?? []))
      .toEqual(
        [await page.getByTestId("blindfold-announcement").textContent()].map((s) =>
          s?.replace(/([a-h])([1-8])/g, "$1 $2"),
        ),
      );
  });
});
