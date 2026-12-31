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

async function openAnalysis(page: Page, path = "/") {
  await openApp(page, path);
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

  test("Delete takes the last move at once; with moves after it, it asks first", async ({ page }) => {
    await openAnalysis(page);
    await move(page, "e2", "e4", "e4");
    await move(page, "e7", "e5", "e5");
    await move(page, "g1", "f3", "Nf3");
    await move(page, "b8", "c6", "Nc6");
    const remove = page.getByRole("button", { name: "Delete" });
    await remove.click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await treeText(page)).toBe("1. e4 e5 2. Nf3");

    // By keyboard: Enter on the question keeps the moves (Cancel has the focus).
    await page.locator('[aria-label="Moves"] [data-node="e2e4 e7e5"]').click();
    await remove.press("Enter");
    const question = page.getByRole("dialog", { name: "Delete e5?" });
    await expect(question).toContainText("This removes e5 and all its continuations");
    await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(question).toHaveCount(0);
    expect(await treeText(page)).toBe("1. e4 e5 2. Nf3");
    await expect(remove).toBeFocused();

    await page.keyboard.press("Enter");
    await question.getByRole("button", { name: "Delete" }).click();
    await expect(question).toHaveCount(0);
    expect(await treeText(page)).toBe("1. e4");
    await expect(current(page)).toHaveAccessibleName("e4");
  });

  test("New board asks first when there are moves on the board", async ({ page }) => {
    await openAnalysis(page);
    const again = page.getByRole("button", { name: "New board" });
    const question = page.getByRole("dialog", { name: "Start a new board?" });
    await move(page, "e2", "e4", "e4");
    await page.getByRole("button", { name: "First move" }).click(); // its move is after the one shown
    await again.click();
    await expect(question).toContainText("This removes all the moves of this analysis.");
    await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(question).toHaveCount(0);
    expect(await treeText(page)).toBe("1. e4");
    await again.click();
    await question.getByRole("button", { name: "New board" }).click();
    await expect(question).toHaveCount(0);
    await expect(page.getByText(/Move any piece to start/)).toBeVisible();
    // Nothing to lose: at once.
    await page.getByRole("button", { name: "Flip board" }).click();
    await again.click();
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "white");
    await expect(page.getByRole("dialog")).toHaveCount(0);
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

  test("a game from Games asks before it takes the place of your own moves (#185)", async ({ page }) => {
    await openAnalysis(page);
    await move(page, "d2", "d4", "d4");
    const menu = page.getByRole("navigation", { name: "Main" });
    await menu.getByText("Play").click();
    await page.getByRole("button", { name: "Play a friend here" }).click();
    await page.getByRole("button", { name: "Start game" }).click();
    await playMoves(page, [["e2", "e4"]]);
    const analyse = page.getByRole("button", { name: /^Analyse the game/ });
    const question = page.getByRole("dialog", { name: "Replace your analysis?" });
    await menu.getByText("Games").click();
    await analyse.click();
    await expect(question).toContainText("This removes all the moves on the Analysis board.");
    await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(question).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Games" })).toBeVisible();
    await menu.getByText("Analysis").click();
    expect(await treeText(page)).toBe("1. d4");

    await menu.getByText("Games").click();
    await analyse.click();
    await question.getByRole("button", { name: "Replace" }).click();
    await expect.poll(() => treeText(page)).toBe("1. e4");
    await expect(page).toHaveURL(/#\/analysis$/);

    // Not changed since: nothing to lose.
    await page.getByRole("button", { name: "Last move" }).click();
    await menu.getByText("Games").click();
    await analyse.click();
    await expect(page.getByRole("heading", { name: "Analysis" })).toBeVisible();
    await expect(current(page)).toHaveCount(0); // opened again, at its start
    await expect(page.getByRole("dialog")).toHaveCount(0);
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
    await expect(page.getByTestId("depth-value")).toHaveText("16");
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

test.describe("the time limit", () => {
  // ?engine=deep&depthMs=N: the engine finds one depth every N ms, as Stockfish does on a hard
  // position or a slow computer. Any search still going after a minute (the limit on a computer)
  // is stopped, at every depth.
  const thinking = (page: Page) => page.getByTestId("engine-lines").locator(".mantine-Loader-root");
  const depth = (page: Page) => page.getByTestId("engine-depth");

  /**
   * Stops the page's time half a second from now. Real time runs on while the test asks the page
   * for its time: a pause 10 ms ahead was sometimes in the past by then ("Cannot fast-forward to
   * the past", WebKit with 8 workers).
   */
  async function pauseSoon(page: Page): Promise<void> {
    const now = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(now + 500);
  }

  test("a search still going after a minute stops: time's up, its deepest lines kept", async ({ page }) => {
    await page.clock.install();
    // One depth every 4.5 s: depth 13 at 58.5 s, depth 14 at 63 s; depth 15 would take 67.5 s.
    await openAnalysis(page, "/?engine=deep&depthMs=4500");
    await expect(depth(page)).toHaveText("depth 1", { timeout: 15_000 }); // 4.5–9 s in
    await pauseSoon(page);
    await page.clock.runFor(15_000); // 20–24.5 s: past the old 15 s, still searching
    await expect(depth(page)).toHaveText(/^depth [45]$/);
    await expect(thinking(page)).toBeVisible();
    await page.clock.runFor(35_000); // 55–59.5 s
    await expect(depth(page)).toHaveText(/^depth 1[23]$/);
    await expect(thinking(page)).toBeVisible();
    await expect(page.getByTestId("engine-line")).toHaveCount(3);

    await page.clock.runFor(10_000); // 65 s or later: stopped at 60 s, after depth 13
    await expect(thinking(page)).toBeHidden();
    await expect(depth(page)).toHaveText("Time's up (1 minute) · depth 13 of 15");
    await expect(page.getByTestId("engine-line")).toHaveCount(3);
    // The engine rests: nothing changes any more.
    await page.clock.runFor(120_000);
    await expect(depth(page)).toHaveText("Time's up (1 minute) · depth 13 of 15");
    await expect(thinking(page)).toBeHidden();
  });

  test("a search that reaches its depth within the minute is never stopped and never says time's up", async ({
    page,
  }) => {
    await page.clock.install();
    await openAnalysis(page, "/?engine=deep"); // one depth every 1.1 s
    await page.getByRole("button", { name: "Analysis settings" }).click();
    await page.getByRole("slider").focus();
    for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("depth-value")).toHaveText("25");
    await page.keyboard.press("Escape");
    await expect(depth(page)).toHaveText(/^depth [12]$/);
    await pauseSoon(page);
    await page.clock.runFor(14_000); // 15.6–17.8 s
    await expect(depth(page)).toHaveText(/^depth 1[456]$/);
    await expect(thinking(page)).toBeVisible();
    await page.clock.runFor(15_000); // 30.6–32.8 s: depth 25 at 27.5 s
    await expect(depth(page)).toHaveText("depth 25");
    await expect(thinking(page)).toBeHidden();
    // Past the minute: still the depth reached, no time's up.
    await page.clock.runFor(60_000);
    await expect(depth(page)).toHaveText("depth 25");
    await expect(page.getByTestId("engine-lines")).not.toContainText("Time's up");
  });

  test("a search stopped before its first line says time's up, not that the game is over", async ({
    page,
  }) => {
    await page.clock.install();
    await openAnalysis(page, "/?engine=deep&depthMs=90000"); // depth 1 would take 90 s
    await expect(thinking(page)).toBeVisible();
    const lines = page.getByTestId("engine-lines");
    await expect(lines).toContainText("Thinking…");
    await pauseSoon(page);
    await page.clock.runFor(55_000); // still searching
    await expect(lines).toContainText("Thinking…");
    await expect(thinking(page)).toBeVisible();
    await page.clock.runFor(6_000); // stopped at 60 s, before depth 1
    await expect(thinking(page)).toBeHidden();
    await expect(lines).toContainText("Time's up: the engine found no line.");
    await expect(lines).not.toContainText("Thinking…");
    await expect(lines).not.toContainText("the game is over");
    await expect(page.getByTestId("engine-line")).toHaveCount(0);
  });

  /** Starts a game against the computer, as White, with an engine that finds one depth every `depthMs`. */
  async function startGame(page: Page, depthMs: number): Promise<void> {
    await openApp(page, `/?engine=deep&depthMs=${depthMs}`);
    await page.getByRole("button", { name: "Play the computer" }).click();
    const dialog = page.getByRole("dialog", { name: "Play the computer" });
    await dialog.getByRole("button", { name: "Start game" }).click();
    await expect(dialog).toBeHidden();
  }

  test("a search stopped below depth 12 gives its best line as the hint once stopped, not before", async ({
    page,
  }) => {
    await page.clock.install();
    // One depth every 6.4 s: depth 9 at 57.6 s, stopped at 60 s; depth 12 would come at 76.8 s.
    await startGame(page, 6_400);
    await pauseSoon(page); // the search has started, or starts as the clock runs on
    await page.clock.runFor(7_000); // 7–8 s into the search
    // The eval bar's first score: depth 1, 6.4 s into the search.
    await expect(page.getByTestId("eval-bar")).not.toHaveAttribute("aria-valuetext", "…");
    await page.getByRole("button", { name: "Hint" }).click();
    const hint = page.getByTestId("hint");
    const where = page.getByRole("button", { name: "Show where" });
    const marked = page.locator('[data-testid="board"] square.marked').filter({ visible: true });
    await expect(hint).toHaveText("Looking for a good move…");
    await page.clock.runFor(47_000); // 54–55 s: depth 8, still searching
    await expect(hint).toHaveText("Looking for a good move…");
    await expect(where).toBeDisabled();
    await expect(marked).toHaveCount(0);
    await page.clock.runFor(8_000); // 62–63 s: stopped at 60 s, at depth 9 (the test engine's best: a2-a3)
    await expect(hint).toHaveText("Hint: move your pawn");
    await expect(marked).toHaveCount(1);
    await where.click();
    await expect(hint).toHaveText("Hint: a3");
  });

  test("a search stopped before its first line gives no hint: time's up, no move found", async ({ page }) => {
    await page.clock.install();
    await startGame(page, 90_000); // depth 1 would take 90 s
    await page.getByRole("button", { name: "Hint" }).click();
    const hint = page.getByTestId("hint");
    await expect(hint).toHaveText("Looking for a good move…");
    await pauseSoon(page);
    await page.clock.runFor(55_000); // still searching
    await expect(hint).toHaveText("Looking for a good move…");
    await page.clock.runFor(6_000); // stopped at 60 s, before its first line
    await expect(hint).toHaveText("Time's up: no move found.");
    await expect(page.getByRole("button", { name: "Show where" })).toBeDisabled();
    await expect(page.locator('[data-testid="board"] square.marked').filter({ visible: true })).toHaveCount(
      0,
    );
  });
});
