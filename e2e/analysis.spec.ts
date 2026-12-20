import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";
import { clickMove, expectMoves, openAnalysisLoadDialog, openApp, playMoves } from "./helpers";

/** The move list of the analysis board, as text ("1. e4 e5 (1... c5) 2. Nf3"). */
const treeText = (page: Page) =>
  page.locator('[aria-label="Moves"]').evaluate((el) => {
    const words: string[] = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      // The moves only, not their marks (★ ! ?? …).
      if (walk.currentNode.parentElement?.closest('[data-testid="move-quality"]')) continue;
      const t = walk.currentNode.textContent?.trim();
      if (t) words.push(t);
    }
    return words.join(" ").replace(/\( /g, "(").replace(/ \)/g, ")");
  });
const current = (page: Page) => page.locator('[aria-label="Moves"] [data-current]');

async function openAnalysis(page: Page) {
  await openApp(page);
  await page.getByRole("navigation", { name: "Main" }).getByText("Analysis").click();
  await expect(page.getByRole("heading", { name: "Analysis" })).toBeVisible();
}

/** Moves on the analysis board and waits until the move list shows it. */
async function move(page: Page, from: string, to: string, san: string) {
  await clickMove(page, from, to);
  await expect(current(page)).toHaveAccessibleName(san);
}

test.describe("analysis board", () => {
  test("both sides move freely, and the engine's lines are always there", async ({ page }) => {
    await openAnalysis(page);
    await expect(page.getByTestId("engine-line")).toHaveCount(3); // no switch needed
    await expect(page.getByTestId("eval-bar")).toBeVisible();
    await move(page, "e2", "e4", "e4");
    await move(page, "e7", "e5", "e5");
    await move(page, "g1", "f3", "Nf3");
    expect(await treeText(page)).toBe("1. e4 e5 2. Nf3");
    await expect(page.getByTestId("engine-line").first()).toContainText("2..."); // the lines start with Black's move
  });

  test("clicking an engine line adds it to the board; the arrows step through it", async ({ page }) => {
    await openAnalysis(page);
    await page.getByTestId("engine-line").first().click(); // the test engine's best line: a3 a5
    expect(await treeText(page)).toBe("1. a3 a5");
    await expect(current(page)).toHaveAccessibleName("a3");
    await page.keyboard.press("ArrowRight");
    await expect(current(page)).toHaveAccessibleName("a5");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(current(page)).toHaveCount(0); // back at the start
  });

  test("another move from an earlier position becomes a side line, and can become the main line", async ({
    page,
  }) => {
    await openAnalysis(page);
    await move(page, "e2", "e4", "e4");
    await move(page, "e7", "e5", "e5");
    await move(page, "g1", "f3", "Nf3");
    await page.locator('[aria-label="Moves"] [data-node="e2e4"]').click();
    await move(page, "c7", "c5", "c5");
    expect(await treeText(page)).toBe("1. e4 e5 (1... c5) 2. Nf3");
    await page.getByRole("button", { name: "Main line" }).click();
    expect(await treeText(page)).toBe("1. e4 c5 (1... e5 2. Nf3)");
    // Playing a move that is already there just goes to it.
    await page.locator('[aria-label="Moves"] [data-node="e2e4"]').click();
    await move(page, "e7", "e5", "e5");
    expect(await treeText(page)).toBe("1. e4 c5 (1... e5 2. Nf3)");
  });

  test("delete removes a move and everything after it", async ({ page }) => {
    await openAnalysis(page);
    await move(page, "e2", "e4", "e4");
    await move(page, "e7", "e5", "e5");
    await move(page, "g1", "f3", "Nf3");
    await page.locator('[aria-label="Moves"] [data-node="e2e4 e7e5"]').click();
    await page.getByRole("button", { name: "Delete" }).click();
    expect(await treeText(page)).toBe("1. e4");
    await expect(current(page)).toHaveAccessibleName("e4");
  });

  test("loads a FEN, and explains a bad one", async ({ page }) => {
    await openAnalysis(page);
    const dialog = await openAnalysisLoadDialog(page);
    await dialog.getByLabel("FEN or PGN").fill("not a position");
    await dialog.getByRole("button", { name: "Load" }).click();
    await expect(dialog.getByRole("alert")).toContainText("neither a FEN nor a PGN");
    await dialog.getByLabel("FEN or PGN").fill("4k3/8/8/8/8/8/4P3/4K3 b - - 0 1");
    await dialog.getByRole("button", { name: "Load" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black"); // Black to move
    await move(page, "e8", "d8", "Kd8");
    expect(await treeText(page)).toBe("1... Kd8");
  });

  test("opens a saved game from the Games page", async ({ page }) => {
    await openApp(page);
    await page.getByRole("button", { name: "Play the computer" }).click();
    const dialog = page.getByRole("dialog", { name: "Play the computer" });
    await dialog.getByText("White", { exact: true }).click();
    await dialog.getByRole("button", { name: "Start game" }).click();
    await expect(dialog).toBeHidden();
    await playMoves(page, [["e2", "e4"]]);
    await expectMoves(page, ["e4", "a5"]);
    await page.getByRole("navigation", { name: "Main" }).getByText("Games").click();
    await page
      .getByRole("button", { name: /Analyse the game/ })
      .first()
      .click();
    await expect(page.getByRole("heading", { name: "Analysis" })).toBeVisible();
    await expect.poll(() => treeText(page)).toBe("1. e4 a5");
  });

  test("the settings menu stays open while changing the eval bar, lines and depth", async ({ page }) => {
    await openAnalysis(page);
    await page.getByRole("button", { name: "Analysis settings" }).click();
    await page.getByRole("switch", { name: "Eval bar" }).click({ force: true }); // Mantine hides the real input
    await expect(page.getByTestId("eval-bar")).toBeHidden();
    await page.locator(".mantine-Popover-dropdown").getByText("1", { exact: true }).click();
    await expect(page.getByTestId("engine-line")).toHaveCount(1);
    await page.getByRole("slider").focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("depth-value")).toHaveText("23");
    await expect(page.getByRole("switch", { name: "Eval bar" })).toBeVisible();
  });

  test("promotes through the piece picker; cancelling plays nothing", async ({ page }) => {
    await openAnalysis(page);
    const dialog = await openAnalysisLoadDialog(page);
    await dialog.getByLabel("FEN or PGN").fill("8/P7/8/8/8/8/8/k6K w - - 0 1");
    await dialog.getByRole("button", { name: "Load" }).click();
    await expect(dialog).toBeHidden();
    await clickMove(page, "a7", "a8");
    await expect(page.getByRole("button", { name: "Promote to queen" })).toBeVisible(); // as a person would see it
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Promote to queen" })).toBeHidden();
    await expect(page.getByText(/Move any piece to start/)).toBeVisible();
    await clickMove(page, "a7", "a8");
    await page.getByRole("button", { name: "Promote to knight" }).click();
    await expect(current(page)).toHaveAccessibleName("a8=N");
    await page.keyboard.press("ArrowLeft");
    await clickMove(page, "a7", "a8");
    await page.getByRole("button", { name: "Promote to queen" }).click();
    await expect(current(page)).toHaveAccessibleName("a8=Q+"); // the queen checks the king on a1 along the file
    expect(await treeText(page)).toBe("1. a8=N (1. a8=Q+)");
  });

  test("with two engines, the analysis engine can be chosen, and the lines say whose they are", async ({
    page,
  }) => {
    await openApp(page, "/?engines=2");
    await page.getByRole("navigation", { name: "Main" }).getByText("Analysis").click();
    await expect(page.getByTestId("engine-name")).toHaveText("· Stockfish 19");
    await page.getByRole("button", { name: "Analysis settings" }).click();
    await page.getByRole("combobox", { name: "Engine" }).click();
    await page.getByRole("option", { name: "Second Engine" }).click();
    await expect(page.getByTestId("engine-name")).toHaveText("· Second Engine");
    await expect(page.getByTestId("engine-line")).toHaveCount(3);
  });

  test("with one engine there is no engine to choose", async ({ page }) => {
    await openAnalysis(page);
    await page.getByRole("button", { name: "Analysis settings" }).click();
    await expect(page.getByRole("switch", { name: "Eval bar" })).toBeAttached();
    await expect(page.getByRole("combobox", { name: "Engine" })).toHaveCount(0);
  });

  test("marks both sides' moves (move feedback), and puts the badge on the board", async ({ page }) => {
    await openAnalysis(page);
    // The test engine's first choices: a3 for White, then a5 for Black.
    await move(page, "a2", "a3", "a3");
    await move(page, "a7", "a5", "a5");
    const marks = page.locator('[aria-label="Moves"] [data-testid="move-quality"]');
    await expect(marks).toHaveCount(2);
    await expect(marks.nth(0)).toHaveAttribute("data-quality", "best"); // White's a3
    await expect(marks.nth(1)).toHaveAttribute("data-quality", "best"); // Black's a5
    await expect(page.locator('[data-testid="board"] [data-quality="best"]')).toHaveCount(1); // badge on a5
    // Switched off in the settings: no marks.
    await page.getByRole("button", { name: "Analysis settings" }).click();
    await page.getByRole("switch", { name: "Move feedback" }).click({ force: true });
    await expect(marks).toHaveCount(0);
  });

  test("marks every move of a loaded game after a jump straight to its end (#92)", async ({ page }) => {
    await openAnalysis(page);
    const dialog = await openAnalysisLoadDialog(page);
    await dialog.getByLabel("FEN or PGN").fill("1. a3 a5 2. b3 b5 3. c3 c5");
    await dialog.getByRole("button", { name: "Load" }).click();
    await expect(dialog).toBeHidden();
    // Last move skips every position between: none was on the board long enough to be searched.
    await page.getByRole("button", { name: "Last move" }).click();
    await expect(current(page)).toHaveAccessibleName("c5");
    const marks = page.locator('[aria-label="Moves"] [data-testid="move-quality"]');
    await expect(marks).toHaveCount(6);
    // The move on the board has its badge too.
    await expect(page.locator('[data-testid="board"] [data-quality]')).toHaveCount(1);
  });
});
