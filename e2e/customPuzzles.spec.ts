/**
 * Create your own puzzle, in a real browser: Puzzles → Made by you → New
 * puzzle; pieces dragged onto the board, moved, dragged off, and put on by
 * clicks; what is wrong with the position said in plain words; the solution
 * played with the engine's help; a name; then the puzzle tried, listed,
 * changed and deleted. Made by you shows the list of your puzzles, or one
 * open to solve (back to the list with "Your puzzles"); each has a "⋯" menu.
 *
 * The positions and the solutions are checked against the FIDE Laws (named
 * with each step). `?madepuzzles=sample` starts with two puzzles
 * (src/test/madePuzzleFixtures.ts); `?madepuzzles=damaged` adds a third,
 * edited by hand against the rules.
 */
import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";
import {
  boardPlacement,
  clickMove,
  clickSquare,
  dragMove,
  greenArrows,
  openApp,
  squaresMarked,
} from "./helpers";

const panel = (page: Page) => page.getByTestId("puzzle-editor");
const problems = (page: Page) => page.getByTestId("editor-problems");
const feedback = (page: Page) => page.getByTestId("puzzle-feedback");
const rows = (page: Page) => page.getByTestId("custom-puzzle-row");
/** Opens a puzzle from the list by its name. */
const openPuzzle = (page: Page, name: string) =>
  page.getByRole("list", { name: "Puzzles you made" }).getByRole("button", { name, exact: true }).click();
/** Chooses an item in a puzzle's "⋯" menu: of the open puzzle, or of the list's row `row`. */
async function puzzleMenu(page: Page, item: string, row?: number): Promise<void> {
  const scope = row === undefined ? page.getByTestId("custom-puzzles") : rows(page).nth(row);
  await scope.getByRole("button", { name: "Puzzle menu" }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

/** Opens Puzzles → Made by you. */
async function openMadeByYou(page: Page, query = ""): Promise<void> {
  await openApp(page, `/${query}`);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Puzzles" }).click();
  await page.getByRole("tab", { name: "Made by you" }).click();
  await expect(page.getByRole("tab", { name: "Made by you" })).toHaveAttribute("aria-selected", "true");
}

/** Centre of a square of the board shown, honouring its orientation. */
async function squareCenter(page: Page, square: string): Promise<{ x: number; y: number }> {
  const board = page.getByTestId("board");
  const box = await board.boundingBox();
  if (!box) throw new Error("board is not visible");
  const flipped = (await board.getAttribute("data-orientation")) === "black";
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]) - 1;
  const size = box.width / 8;
  return {
    x: box.x + ((flipped ? 7 - file : file) + 0.5) * size,
    y: box.y + ((flipped ? rank : 7 - rank) + 0.5) * size,
  };
}

/** Lets the page draw two frames (chessground moves a dragged piece in animation frames). */
async function nextFrames(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}

/** Drags a piece from a palette ("White king") onto a square, as a person does. */
async function dragOn(page: Page, piece: string, square: string): Promise<void> {
  const source = await page.getByRole("button", { name: piece, exact: true }).boundingBox();
  if (!source) throw new Error(`no ${piece} in the palettes`);
  const from = { x: source.x + source.width / 2, y: source.y + source.height / 2 };
  const to = await squareCenter(page, square);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await nextFrames(page);
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await nextFrames(page);
  await page.mouse.up();
}

/** Drags the piece on `square` off the board (onto the panel). */
async function dragOff(page: Page, square: string): Promise<void> {
  const from = await squareCenter(page, square);
  const away = await panel(page).boundingBox();
  if (!away) throw new Error("no panel");
  const to = { x: away.x + away.width / 2, y: away.y + away.height - 40 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await nextFrames(page);
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await nextFrames(page);
  await page.mouse.up();
}

/** The board part of the editor's FEN (what is on the board now). */
const boardFen = (page: Page) => page.getByTestId("board");

test.describe("the editor's picked piece", () => {
  for (const width of [1440, 1280, 1100]) {
    test(`at ${width} px: the line and its Stop button fit, nothing cut (#11)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await openMadeByYou(page);
      await page.getByRole("button", { name: "New puzzle" }).click();
      await page.getByRole("button", { name: "Black pawn", exact: true }).click();
      const stop = page.getByTestId("editor-picked").getByRole("button", { name: "Stop" });
      await expect(stop).toBeVisible();
      const label = stop.locator(".mantine-Button-label");
      const [scroll, client] = await label.evaluate((el) => [el.scrollWidth, el.clientWidth]);
      expect(scroll, "the Stop label is cut").toBeLessThanOrEqual(client + 1);
      await expect(label).toHaveText("Stop");
    });
  }
});

test.describe("create your own puzzle", () => {
  test("set up by dragging, record the solution, name it, save, see it listed, try it, edit it, delete it", async ({
    page,
  }) => {
    await openMadeByYou(page);
    await expect(page.getByTestId("custom-puzzles-empty")).toBeVisible();
    await page.getByRole("button", { name: "New puzzle" }).click();
    await expect(page.getByTestId("editor-step")).toHaveText("Step 1 of 2: set up the position");

    // An empty board: each side needs its king (FIDE 2.2).
    await expect(problems(page)).toContainText("Put a white king on the board.");
    await expect(problems(page)).toContainText("Put a black king on the board.");
    const next = page.getByRole("button", { name: "Next: play the solution" });
    await expect(next).toBeDisabled();

    await dragOn(page, "White king", "g1");
    await dragOn(page, "Black king", "h8");
    await expect(boardFen(page)).toHaveAttribute("data-fen", "7k/8/8/8/8/8/8/6K1");
    // Two bare kings: no checkmate is possible (5.2.2).
    await expect(problems(page)).toHaveText(
      /Neither side has the pieces to checkmate: the game would already be a draw\. Add some pieces\./,
    );

    // A pawn on the last rank is refused (3.7.5); dragged off the board, it is gone.
    await dragOn(page, "White pawn", "a8");
    await expect(problems(page)).toContainText(
      "Pawns never stand on the first or the last rank: move the pawn on a8.",
    );
    await dragOff(page, "a8");
    await expect(boardFen(page)).toHaveAttribute("data-fen", "7k/8/8/8/8/8/8/6K1");

    // Picked, a piece goes on the squares clicked.
    const blackPawn = page.getByRole("button", { name: "Black pawn", exact: true });
    await blackPawn.click();
    await expect(blackPawn).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("editor-picked")).toContainText("Clicks put a black pawn on the board");
    await clickSquare(page, "g7");
    await clickSquare(page, "h7");
    await clickSquare(page, "a7");
    await clickSquare(page, "a7"); // clicked again: off
    await blackPawn.click();
    await expect(blackPawn).toHaveAttribute("aria-pressed", "false");

    // A rook dragged on, then moved on the board.
    await dragOn(page, "White rook", "b1");
    await dragMove(page, "b1", "a1");
    await expect(boardFen(page)).toHaveAttribute("data-fen", "7k/6pp/8/8/8/8/8/R5K1");
    await expect(page.getByTestId("editor-ready")).toHaveText("The position is ready.");
    await expect(page.getByTestId("editor-fen")).toHaveText("7k/6pp/8/8/8/8/8/R5K1 w - - 0 1");
    // No king and rook on their first squares: no castling to offer (3.8.2.1).
    await expect(page.getByTestId("editor-castling")).toHaveCount(0);

    await next.click();
    await expect(page.getByTestId("editor-step")).toHaveText(
      "Step 2 of 2: play the solution, then name the puzzle",
    );
    await expect(page.getByTestId("solution-problem")).toHaveText(
      "Play the solution on the board, starting with White's move.",
    );
    // The engine helps: the eval bar and its lines.
    await expect(page.getByTestId("eval-bar")).toBeVisible();
    await expect(page.getByTestId("engine-line").first()).toBeVisible();

    // 1.Ra8 is checkmate (5.1.1): nothing beats mating, so it is marked the best move.
    await clickMove(page, "a1", "a8");
    const solution = page.getByTestId("solution-moves");
    await expect(solution.locator("li")).toHaveText(["1.Ra8#★"]);
    await expect(solution.getByTestId("move-quality")).toHaveAttribute("data-quality", "best");
    await expect(page.getByTestId("solution-problem")).toHaveCount(0);
    // Taken back and played again.
    await page.getByRole("button", { name: "Take back" }).click();
    await expect(page.getByTestId("solution-empty")).toBeVisible();
    await clickMove(page, "a1", "a8");
    await expect(solution.locator("li")).toHaveCount(1);

    // A name is needed.
    const save = page.getByRole("button", { name: "Save puzzle" });
    await save.click();
    await expect(page.getByTestId("editor-error")).toHaveText("Give the puzzle a name.");
    await page.getByLabel("Name").fill("Back-rank mate");
    await page.getByLabel("Note").fill("Look at the back rank.");
    await save.click();

    // Saved: open to try at once.
    await expect(page.getByTestId("custom-puzzle-saved")).toHaveText("Saved. Try it now.");
    await expect(page.getByTestId("custom-puzzle-name")).toHaveText("Back-rank mate");
    await expect(page.getByTestId("custom-puzzle-note")).toHaveText("Look at the back rank.");
    await expect(feedback(page)).toHaveText("Your turn: find the best move for White.");

    // Try it: a wrong move goes back, the right one solves it.
    await clickMove(page, "a1", "a2");
    await expect(feedback(page)).toHaveText("That's not the move. Try again.");
    await clickMove(page, "a1", "a8");
    await expect(feedback(page)).toHaveText("Done, but with a mistake: it does not count as solved.");
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(feedback(page)).toHaveText("Your turn: find the best move for White.");
    await clickMove(page, "a1", "a8");
    await expect(feedback(page)).toHaveText("Solved!");

    // Edit, from its menu: it opens at its solution; a new name is saved.
    await puzzleMenu(page, "Edit");
    await expect(page.getByTestId("editor-step")).toHaveText(
      "Step 2 of 2: play the solution, then name the puzzle",
    );
    await expect(page.getByLabel("Name")).toHaveValue("Back-rank mate");
    await page.getByLabel("Name").fill("Mate on a8");
    await save.click();
    await expect(page.getByTestId("custom-puzzle-name")).toHaveText("Mate on a8");

    // Listed.
    await page.getByRole("button", { name: "Your puzzles" }).click();
    await expect(page.getByTestId("custom-puzzles-title")).toHaveText("Your puzzles (1)");
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText("Mate on a8");
    await expect(rows(page)).toContainText("White to play · 1 move");

    // Delete, after a confirmation.
    await puzzleMenu(page, "Delete", 0);
    await expect(page.getByText("Are you sure?")).toBeVisible();
    // Keep and Delete side by side, Keep on the left.
    const keep = page.getByTestId("delete-confirm").getByRole("button", { name: "Keep" });
    const sure = page.getByTestId("delete-confirm").getByRole("button", { name: "Delete" });
    const [k, d] = await Promise.all([keep.boundingBox(), sure.boundingBox()]);
    if (!k || !d) throw new Error("no layout");
    expect(Math.abs(k.y - d.y)).toBeLessThanOrEqual(2);
    expect(k.x + k.width).toBeLessThanOrEqual(d.x);
    await keep.click();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(rows(page)).toHaveCount(1);
    await puzzleMenu(page, "Delete", 0);
    await page.getByTestId("delete-confirm").getByRole("button", { name: "Delete" }).click();
    await expect(rows(page)).toHaveCount(0);
    await expect(page.getByTestId("custom-puzzles-empty")).toBeVisible();
  });

  test("the list, and one puzzle open: the count, New puzzle, each row's side, moves and date, its menu; back to the list", async ({
    page,
  }) => {
    await openMadeByYou(page, "?madepuzzles=sample");
    const header = page.getByTestId("custom-puzzles-header");
    await expect(page.getByTestId("custom-puzzles-title")).toHaveText("Your puzzles (2)");
    await expect(header.getByRole("button", { name: "New puzzle" })).toBeVisible();
    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).nth(0)).toContainText("Back rank");
    await expect(rows(page).nth(0)).toContainText("Black to play · 2 moves");
    await expect(rows(page).nth(0)).toContainText("11 Dec 2026");
    await expect(rows(page).nth(1)).toContainText("Mate on f7");
    await expect(rows(page).nth(1)).toContainText("White to play · 1 move");
    await expect(rows(page).nth(1)).toContainText("10 Dec 2026");
    // The newest is on the board; nothing to solve in the panel until one is opened.
    await expect.poll(() => boardPlacement(page)).toBe("3r2k1/5ppp/8/8/8/4R3/5PPP/6K1");
    await expect(feedback(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Hint" })).toHaveCount(0);

    // The older one opens: back to the list, its menu, its name and side, the task; no New puzzle.
    await openPuzzle(page, "Mate on f7");
    await expect(page.getByRole("button", { name: "Your puzzles" })).toBeVisible();
    await expect(
      page.getByTestId("custom-puzzles").getByRole("button", { name: "Puzzle menu" }),
    ).toBeVisible();
    await expect(page.getByTestId("custom-puzzle-name")).toHaveText("Mate on f7");
    await expect(page.getByTestId("custom-puzzle").getByText("White to play", { exact: true })).toBeVisible();
    await expect(feedback(page)).toHaveText("Your turn: find the best move for White.");
    await expect(page.getByRole("button", { name: "Hint" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Show solution" })).toBeVisible();
    await expect(page.getByRole("button", { name: "New puzzle" })).toHaveCount(0);
    await expect(rows(page)).toHaveCount(0);
    await expect
      .poll(() => boardPlacement(page))
      .toBe("r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR");

    // Back: the list, with this puzzle on the board and marked.
    await page.getByRole("button", { name: "Your puzzles" }).click();
    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).nth(1)).toHaveAttribute("data-current", "true");
    await expect(feedback(page)).toHaveCount(0);
    // A move on the board opens the puzzle it shows, and counts: 4.Qxf7# (FIDE 5.1.1).
    await clickMove(page, "h5", "f7");
    await expect(page.getByTestId("custom-puzzle-name")).toHaveText("Mate on f7");
    await expect(feedback(page)).toHaveText("Solved!");
    await page.getByRole("button", { name: "Your puzzles" }).click();

    // A row's menu: Edit opens the editor on that puzzle; Cancel comes back to the list.
    await puzzleMenu(page, "Edit", 0);
    await expect(page.getByLabel("Name")).toHaveValue("Back rank");
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByTestId("custom-puzzles-title")).toHaveText("Your puzzles (2)");
    // Delete asks first, in the menu; then only that puzzle goes.
    await puzzleMenu(page, "Delete", 0);
    await expect(page.getByRole("menu").getByText("Are you sure?")).toBeVisible();
    await page.getByTestId("delete-confirm").getByRole("button", { name: "Delete" }).click();
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText("Mate on f7");
    await expect(page.getByTestId("custom-puzzles-title")).toHaveText("Your puzzles (1)");
  });

  test("a puzzle against the rules (its row edited by hand) is listed, says why, cannot be edited, and can be deleted", async ({
    page,
  }) => {
    // Rust reads the row without a problem (it checks the shape only); the app's check by the rules finds it.
    await openMadeByYou(page, "?madepuzzles=damaged");
    await expect(page.getByTestId("custom-puzzles-title")).toHaveText("Your puzzles (3)");
    await expect(rows(page).nth(0)).toContainText("Edited by hand");
    await openPuzzle(page, "Edited by hand");
    // FIDE 3.7.3.1: en passant on d6 only right after a Black pawn went d7-d5, and none stands on d5.
    await expect(page.getByTestId("custom-puzzle-problem")).toHaveText(
      "This puzzle cannot be opened. It is damaged: Its FEN allows en passant on d6, but no Black pawn has just moved two squares past it.",
    );
    await expect(feedback(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Hint" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Show solution" })).toHaveCount(0);
    await page.getByTestId("custom-puzzles").getByRole("button", { name: "Puzzle menu" }).click();
    await expect(page.getByRole("menuitem", { name: "Delete" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Edit" })).toHaveCount(0);
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByTestId("delete-confirm").getByRole("button", { name: "Delete" }).click();
    await expect(page.getByTestId("custom-puzzles-title")).toHaveText("Your puzzles (2)");
    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).nth(0)).toContainText("Back rank");
  });

  test("with none yet: a friendly line and New puzzle", async ({ page }) => {
    await openMadeByYou(page);
    const empty = page.getByTestId("custom-puzzles-empty");
    await expect(empty).toContainText("No puzzles yet.");
    await expect(page.getByTestId("custom-puzzles-title")).toHaveText("Your puzzles");
    await expect(page.getByRole("button", { name: "New puzzle" })).toHaveCount(1);
    await empty.getByRole("button", { name: "New puzzle" }).click();
    await expect(page.getByTestId("editor-step")).toHaveText("Step 1 of 2: set up the position");
  });

  test("the three Puzzles tabs stay on one line, whole, with My puzzles' due count", async ({ page }) => {
    for (const size of [
      { width: 1280, height: 820 },
      { width: 900, height: 600 },
      { width: 1600, height: 1000 },
    ]) {
      await page.setViewportSize(size);
      await openMadeByYou(page, "?mypuzzles=sample");
      await expect(page.getByTestId("my-puzzles-due")).toHaveText("1");
      const tabs = await page.getByRole("tab").evaluateAll((list) =>
        list.map((tab) => {
          const box = tab.getBoundingClientRect();
          const label = tab.querySelector(".mantine-Tabs-tabLabel");
          const range = document.createRange();
          if (label) range.selectNodeContents(label);
          const text = range.getBoundingClientRect();
          return {
            label: label?.textContent,
            top: Math.round(box.top),
            // The label's text lies inside its tab: nothing is cut.
            whole: text.left >= box.left && text.right <= box.right && tab.scrollWidth <= tab.clientWidth,
          };
        }),
      );
      expect(tabs.map((t) => t.label)).toEqual(["Lichess puzzles", "My puzzles", "Made by you"]);
      expect(new Set(tabs.map((t) => t.top)).size, `one line at ${size.width}x${size.height}`).toBe(1);
      expect(tabs.every((t) => t.whole)).toBe(true);
    }
  });

  test("Clear board and Flip board sit under the board, on the right; there is no Starting position button", async ({
    page,
  }) => {
    await openMadeByYou(page);
    await page.getByRole("button", { name: "New puzzle" }).click();
    await expect(page.getByRole("button", { name: "Starting position" })).toHaveCount(0);
    await dragOn(page, "White king", "g1");
    await dragOn(page, "Black king", "h8");
    await expect(boardFen(page)).toHaveAttribute("data-fen", "7k/8/8/8/8/8/8/6K1");
    const tools = page.getByTestId("editor-tools");
    const clear = tools.getByRole("button", { name: "Clear board" });
    // Under the lower palette and at the board's right edge.
    const [board, lower, button] = await Promise.all([
      boardFen(page).boundingBox(),
      page.getByRole("group", { name: "White pieces" }).boundingBox(),
      clear.boundingBox(),
    ]);
    if (!board || !lower || !button) throw new Error("no layout");
    expect(button.y).toBeGreaterThanOrEqual(lower.y + lower.height);
    expect(Math.abs(button.x + button.width - (board.x + board.width))).toBeLessThanOrEqual(50);
    await tools.getByRole("button", { name: "Flip board" }).click();
    await expect(boardFen(page)).toHaveAttribute("data-orientation", "black");
    await clear.click();
    await expect(boardFen(page)).toHaveAttribute("data-fen", "8/8/8/8/8/8/8/8");
  });

  test("a puzzle with a reply: your moves are checked, the reply is played for you, the hint helps on each move", async ({
    page,
  }) => {
    await openMadeByYou(page, "?madepuzzles=sample");
    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).first()).toContainText("Back rank");
    await expect(rows(page).first()).toContainText("Black to play · 2 moves");
    await openPuzzle(page, "Back rank");
    // Black solves it, so Black is at the bottom.
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await expect(feedback(page)).toHaveText("Your turn: find the best move for Black.");
    // The hint: the piece first, then the move as a green arrow.
    const hint = page.getByTestId("puzzle-hint");
    await page.getByRole("button", { name: "Hint" }).click();
    await expect.poll(() => squaresMarked(page, "marked")).toEqual(["d8"]);
    await expect(hint).toHaveText("Hint: move your rook");
    await page.getByRole("button", { name: "Show where" }).click();
    await expect(hint).toHaveText("Hint: Rd1+");
    await expect(greenArrows(page)).toHaveCount(1);
    await clickMove(page, "d8", "d1");
    // 30…Rd1+: White's only answer is 31.Re1 (FIDE 3.9: the check must be met).
    await expect(page.getByTestId("puzzle-last-move")).toHaveText("White played 31. Re1");
    await expect(feedback(page)).toHaveText("Your turn: find the best move for Black.");
    // The next move to find: the hint again, from its first step.
    await expect(greenArrows(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Hint" }).click();
    await expect.poll(() => squaresMarked(page, "marked")).toEqual(["d1"]);
    await page.getByRole("button", { name: "Show where" }).click();
    await expect(hint).toHaveText("Hint: Rxe1#");
    await expect(greenArrows(page)).toHaveCount(1);
    await clickMove(page, "d1", "e1");
    await expect(feedback(page)).toHaveText("Solved!");
    // Solved: the moves to go back through. By hand: 30…Rd1+ 31.Re1 Rxe1#.
    const shown = page.getByRole("list", { name: "Moves" }).locator("[data-current]");
    await expect(shown).toHaveText("Rxe1#");
    await expect.poll(() => boardPlacement(page)).toBe("6k1/5ppp/8/8/8/8/5PPP/4r1K1");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(shown).toHaveText("Re1");
    await expect.poll(() => boardPlacement(page)).toBe("6k1/5ppp/8/8/8/8/5PPP/3rR1K1");
  });

  test("Show solution: the board stays at the puzzle's position, and the solution is stepped through", async ({
    page,
  }) => {
    await openMadeByYou(page, "?madepuzzles=sample");
    await openPuzzle(page, "Back rank");
    await expect(feedback(page)).toHaveText("Your turn: find the best move for Black.");
    const start = "3r2k1/5ppp/8/8/8/4R3/5PPP/6K1"; // BACK_RANK_FEN
    await expect.poll(() => boardPlacement(page)).toBe(start);
    await page.getByRole("button", { name: "Show solution" }).click();
    await expect(feedback(page)).toHaveText("Here is the solution.");
    const list = page.getByRole("list", { name: "Moves" });
    const shown = list.locator("[data-current]");
    await expect(list.locator("[data-ply]")).toHaveText(["Rd1+", "Re1", "Rxe1#"]);
    await expect(shown).toHaveCount(0); // nothing played yet
    await expect.poll(() => boardPlacement(page)).toBe(start);
    await page.getByRole("button", { name: "Forward" }).click();
    await expect(shown).toHaveText("Rd1+");
    await expect.poll(() => boardPlacement(page)).toBe("6k1/5ppp/8/8/8/4R3/5PPP/3r2K1");
    await expect.poll(() => squaresMarked(page, "check")).toEqual(["g1"]); // White's king in check
    await page.keyboard.press("ArrowRight");
    await expect(shown).toHaveText("Re1");
    await expect.poll(() => boardPlacement(page)).toBe("6k1/5ppp/8/8/8/8/5PPP/3rR1K1");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(shown).toHaveText("Rd1+");
    await page.keyboard.press("ArrowLeft");
    await expect(shown).toHaveCount(0);
    await expect.poll(() => boardPlacement(page)).toBe(start);
    await list.getByRole("button", { name: "Rxe1#" }).click();
    await expect(shown).toHaveText("Rxe1#");
    await expect.poll(() => boardPlacement(page)).toBe("6k1/5ppp/8/8/8/8/5PPP/4r1K1");

    // The other one, a mate in one: the solution on request, one step away.
    await page.getByRole("button", { name: "Your puzzles" }).click();
    await openPuzzle(page, "Mate on f7");
    await expect(page.getByTestId("custom-puzzle-name")).toHaveText("Mate on f7");
    await page.getByRole("button", { name: "Show solution" }).click();
    await expect(feedback(page)).toHaveText("Here is the solution.");
    await expect
      .poll(() => boardPlacement(page))
      .toBe("r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR");
    await page.keyboard.press("ArrowRight");
    await expect(shown).toHaveText("Qxf7#");
    await expect
      .poll(() => boardPlacement(page))
      .toBe("r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR");
  });

  test("castling and en passant are offered only where the rules allow them; a FEN loads; Cancel asks first", async ({
    page,
  }) => {
    await openMadeByYou(page);
    await page.getByRole("button", { name: "New puzzle" }).click();
    const fen = page.getByRole("textbox", { name: "FEN" });
    await fen.fill("nonsense");
    await page.getByRole("button", { name: "Load" }).click();
    await expect(
      panel(page).getByText("That FEN cannot be read: the pieces (its first part) cannot be read."),
    ).toBeVisible();

    // Black's pawn just came d7–d5 beside White's pawn on e5; both kings and rooks at home.
    await fen.fill("r3k2r/8/8/3pP3/8/8/8/R3K2R w KQkq - 0 20");
    await page.getByRole("button", { name: "Load" }).click();
    await expect(page.getByTestId("editor-fen")).toHaveText("r3k2r/8/8/3pP3/8/8/8/R3K2R w KQkq - 0 20");
    const castling = page.getByTestId("editor-castling");
    await expect(castling.getByRole("checkbox")).toHaveCount(4);
    await castling.getByRole("checkbox", { name: "White can castle long (O-O-O)" }).uncheck();
    await expect(page.getByTestId("editor-fen")).toHaveText("r3k2r/8/8/3pP3/8/8/8/R3K2R w Kkq - 0 20");
    const enPassant = page.getByTestId("editor-en-passant").getByRole("checkbox");
    await expect(enPassant).toHaveAccessibleName(
      "Black's last move was d7–d5: White may take it en passant on d6",
    );
    await enPassant.check();
    await expect(page.getByTestId("editor-fen")).toHaveText("r3k2r/8/8/3pP3/8/8/8/R3K2R w Kkq d6 0 20");
    // The rook on h1 moved: White can no longer castle short (3.8.2.1).
    await dragMove(page, "h1", "h3");
    await expect(castling.getByRole("checkbox")).toHaveCount(3);
    await expect(castling.getByRole("checkbox", { name: "White can castle short (O-O)" })).toHaveCount(0);
    // Black to play: en passant was White's to take, so it goes.
    await panel(page).getByText("Black to play", { exact: true }).click();
    await expect(page.getByTestId("editor-en-passant")).toHaveCount(0);
    await expect(page.getByTestId("editor-fen")).toHaveText("r3k2r/8/8/3pP3/8/7R/8/R3K3 b kq - 0 20");

    // The rook checks Black's king: fine with Black to play, refused with White to play (3.9.2).
    await dragOff(page, "e5");
    await dragMove(page, "h3", "e3");
    await expect(page.getByTestId("editor-ready")).toBeVisible();
    await panel(page).getByText("White to play", { exact: true }).click();
    await expect(problems(page)).toHaveText(
      /Black's king is in check, but it is White's turn: the side not to play is never in check\./,
    );

    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByText("Leave without saving?")).toBeVisible();
    await page.getByRole("button", { name: "Stay" }).click();
    await expect(panel(page)).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Leave" }).click();
    await expect(page.getByTestId("custom-puzzles-empty")).toBeVisible();
  });

  test("starts from the Analysis board's position; a changed position clears the solution", async ({
    page,
  }) => {
    await openApp(page);
    const nav = page.getByRole("navigation", { name: "Main" });
    await nav.getByRole("link", { name: "Analysis" }).click();
    await clickMove(page, "e2", "e4");
    await expect(page.getByRole("region", { name: "Moves" }).getByText("e4")).toBeVisible();
    await nav.getByRole("link", { name: "Puzzles" }).click();
    await page.getByRole("tab", { name: "Made by you" }).click();
    await page.getByRole("button", { name: "New puzzle" }).click();
    await page.getByRole("button", { name: "From the Analysis board" }).click();
    await expect(page.getByTestId("editor-fen")).toHaveText(
      "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
    );
    await page.getByRole("button", { name: "Next: play the solution" }).click();
    await clickMove(page, "e7", "e5");
    await expect(page.getByTestId("solution-moves").locator("li")).toHaveCount(1);

    await page.getByRole("button", { name: "Change the position" }).click();
    await expect(
      panel(page).getByText("Changing the position clears the solution you played."),
    ).toBeVisible();
    await dragOff(page, "a7");
    await expect(page.getByTestId("editor-solution-cleared")).toHaveText(
      "The position changed, so the solution you played was cleared.",
    );
    await page.getByRole("button", { name: "Next: play the solution" }).click();
    await expect(page.getByTestId("solution-empty")).toBeVisible();
  });
});
