// Local visual check: saves screens of every state to screenshots/ (git-ignored).
// Run: pnpm screenshots   (WebKit, the engine the desktop app uses on Linux and macOS)
// The engine here is the test engine, so its moves and scores are not Stockfish's.
import { expect, type Page, test } from "@playwright/test";
import { clickMove, openApp, playMoves, setPosition } from "./helpers";

test.skip(!process.env.SCREENSHOTS, "only for local visual checks (pnpm screenshots)");

const shot = (page: Page, name: string) => page.screenshot({ path: `screenshots/${name}.png` });

async function computerGame(page: Page, color: "White" | "Black" = "White") {
  await page.getByRole("button", { name: "Play the computer" }).click();
  const dialog = page.getByRole("dialog", { name: "Play the computer" });
  await dialog.getByText(color, { exact: true }).click();
  await dialog.getByRole("button", { name: "Start game" }).click();
  await expect(dialog).toBeHidden();
}

async function fromPosition(page: Page, fen: string, color: "white" | "black") {
  await page.evaluate((arg) => window.__eighthRankE2e?.startComputerGameFrom(arg.fen, arg.color), {
    fen,
    color,
  });
}

test("screens", async ({ page }) => {
  await openApp(page);
  await shot(page, "01-start-free-board");

  await computerGame(page);
  await shot(page, "02-play-the-computer-dialog-closed");
  await page.getByRole("button", { name: "Hint" }).click();
  await expect(page.getByTestId("hint")).toContainText("move your");
  await shot(page, "03-hint-step-1-which-piece");
  await page.getByRole("button", { name: "Show where" }).click();
  await expect(page.getByTestId("hint")).not.toContainText("move your");
  await shot(page, "04-hint-step-2-where");
  await playMoves(page, [["e2", "e4"]]);
  await expect(page.locator('[aria-label="Moves"] [data-ply]')).toHaveCount(2);

  await page.getByRole("button", { name: "View settings" }).click();
  await page
    .getByRole("switch", { name: "Engine lines" })
    .or(page.getByLabel("Engine lines"))
    .first()
    .check({ force: true });
  await page.waitForTimeout(300);
  await shot(page, "05-view-settings");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("engine-line")).toHaveCount(3);
  await shot(page, "06-engine-lines");
  await page.getByTestId("engine-line").first().click();
  await page.keyboard.press("ArrowRight");
  await shot(page, "07-engine-line-opened");
  await page.keyboard.press("Escape");

  await fromPosition(page, "r5k1/8/8/8/3Q4/8/8/7K w - - 0 1", "white");
  await expect(page.getByTestId("eval-bar")).toHaveAttribute("aria-valuetext", "+4.0");
  await playMoves(page, [["d4", "a7"]]);
  await expect(page.locator('[data-testid="board"] svg.cg-custom-svgs [data-quality]')).toHaveCount(1);
  await page.waitForTimeout(600);
  await shot(page, "07b-move-feedback-blunder");

  await fromPosition(page, "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", "white");
  await playMoves(page, [["a1", "a8"]]);
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.waitForTimeout(300);
  await shot(page, "08-you-won-by-checkmate");

  await fromPosition(page, "k7/8/8/8/8/8/r5PP/7K b - - 0 1", "white");
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.waitForTimeout(300);
  await shot(page, "09-computer-won-by-checkmate");

  await page.getByRole("alertdialog").getByRole("button", { name: "New game" }).click();
  await computerGame(page);
  await playMoves(page, [["e2", "e4"]]);
  await page.getByRole("button", { name: "Resign" }).click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.waitForTimeout(300);
  await shot(page, "10-you-resigned");

  await page.getByRole("alertdialog").getByRole("button", { name: "New game" }).click();
  await setPosition(page, "7k/8/6Q1/8/8/8/8/K7 w - - 0 1");
  await playMoves(page, [["g6", "f7"]]);
  await page.waitForTimeout(300);
  await shot(page, "11-stalemate-draw");

  await page.getByRole("alertdialog").getByRole("button", { name: "New game" }).click();
  await playMoves(page, [
    ["f2", "f3"],
    ["e7", "e5"],
    ["g2", "g4"],
    ["d8", "h4"],
  ]);
  await page.waitForTimeout(300);
  await shot(page, "12-free-board-checkmate");
  await page.getByRole("alertdialog").getByRole("button", { name: "Close" }).click();
  await shot(page, "13-card-closed-final-position");
});

test("coach and safety view screens", async ({ page }) => {
  await openApp(page);
  // The coach: Qa7?? Rxa7, looked at from the move itself (its badge on the board).
  await fromPosition(page, "r5k1/8/8/8/3Q4/8/8/7K w - - 0 1", "white");
  await expect(page.getByTestId("eval-bar")).toHaveAttribute("aria-valuetext", "+4.0");
  await playMoves(page, [["d4", "a7"]]);
  await expect(page.getByTestId("coach")).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.waitForTimeout(600);
  await shot(page, "14-coach-sentence");

  // The safety view: Black threatens Ra1# and Rxe4.
  await fromPosition(page, "r3r1k1/5ppp/8/8/4N3/8/5PPP/6K1 w - - 0 1", "white");
  await page.getByRole("button", { name: "Safety view" }).click();
  await expect(page.locator('[data-testid="board"] [data-safety="free"]')).toHaveCount(1);
  await page.mouse.move(0, 0); // no tooltip over the board
  await page.waitForTimeout(600);
  await shot(page, "15-safety-view");

  // Both on the analysis board.
  await page.getByRole("navigation", { name: "Main" }).getByText("Analysis").click();
  await page.getByRole("button", { name: "Load" }).click();
  const dialog = page.getByRole("dialog", { name: "Load a position or game" });
  await dialog.getByLabel("FEN or PGN").fill("r5k1/8/8/8/3Q4/8/8/7K w - - 0 1");
  await dialog.getByRole("button", { name: "Load" }).click();
  await expect(dialog).toBeHidden(); // a click while it closes would be lost
  await expect(page.getByTestId("eval-bar")).toHaveAttribute("aria-valuetext", "+4.0");
  await clickMove(page, "d4", "a7");
  await expect(page.getByTestId("coach")).toBeVisible();
  await page.mouse.move(0, 0);
  await page.waitForTimeout(600);
  await shot(page, "16-analysis-coach-and-safety-view");
});

test("update dialog", async ({ page }) => {
  // The dialog a newer version found at start-up opens, ordinary and critical.
  for (const [mode, name] of [
    ["available", "17-update-dialog"],
    ["critical", "18-update-dialog-critical"],
  ] as const) {
    await openApp(page, `/?update=${mode}`);
    const dialog = page.getByRole("dialog", { name: "8th Rank 0.3.1 is available" });
    await expect(dialog.getByRole("button", { name: "Update now" })).toBeVisible();
    await page.mouse.move(0, 0);
    await page.waitForTimeout(600); // the dialog's opening animation
    await shot(page, name);
  }
});
