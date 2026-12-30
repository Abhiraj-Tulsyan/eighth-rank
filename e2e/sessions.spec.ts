/**
 * Sessions (owner, 2026-12-15), in a real browser: Sessions in the left menu,
 * Start session, and the free board: any piece to any square with no rules
 * (White twice in a row, a king two squares that leaves its rook, a pawn's
 * diagonal step that takes nothing beside it), pieces dragged on from the
 * palettes and off the board, a picked piece clicked on, the last change
 * shown, Undo and Redo, Start position, Clear board, Flip, arrows, and End
 * session. What the session keeps (the board's data-fen, what students are
 * sent) is checked beside what is drawn.
 */
import { expect, type Page } from "@playwright/test";
import type { PuzzleData_Serialize as PuzzleData } from "../src/lib/bindings";
import { test } from "./fixtures";
import {
  boardPlacement,
  clickMove,
  clickSquare,
  dragFromPalette,
  dragMove,
  dragOffBoard,
  drawArrow,
  editorBoardProblems,
  greenArrows,
  openApp,
  squaresMarked,
} from "./helpers";

const panel = (page: Page) => page.getByTestId("session-panel");
const mode = (page: Page) => page.getByRole("radiogroup", { name: "Session mode" });
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";

async function startSession(page: Page, url?: string): Promise<void> {
  await openApp(page, url);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sessions" }).click();
  await page.getByTestId("session-start").click();
  await expect(page.getByTestId("session-code-text")).toHaveText("7KQ2-M9XA-3FD8");
  await page.getByTestId("session-done").click();
  // Wait for the closing invitation to stop intercepting board clicks.
  await expect(page.getByTestId("session-done")).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
}

/** The pieces as the session keeps them (beside what chessground draws: `boardPlacement`). */
const kept = (page: Page) => page.getByTestId("board").getAttribute("data-fen");

/** The squares the board shows as its last change. */
const lastChange = (page: Page) => squaresMarked(page, "last-move");

test("only shows the session clock during the teacher's last hour", async ({ page }) => {
  await page.clock.install();
  await startSession(page);
  const remaining = page.getByTestId("session-remaining");
  await expect(remaining).toHaveCount(0);
  await page.clock.fastForward(11 * 3600000 - 60000);
  await expect(remaining).toHaveCount(0);
  await page.clock.fastForward(60000);
  await expect(remaining).toHaveText(/^(1:00:00|59:5[0-9]) left$/);
});
test("keeps names and totals visible when a late student scrolls through earlier puzzle scores", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await page.clock.install();
  await openApp(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sessions" }).click();
  await page.getByTestId("session-code-input").fill("7KQ2M9XA3FD8");
  await page.getByTestId("session-join").click();
  await expect(page.getByTestId("session-follow")).toBeVisible();
  await page.clock.fastForward(11 * 3600000 + 60000);
  await expect(page.getByTestId("session-remaining")).toHaveCount(0);
  await page.evaluate(() => {
    for (let round = 1; round <= 30; round++)
      window.__eighthRankE2e?.sessionPuzzle({
        round,
        data: { kind: "recap", scores: round === 2 ? null : [[2, 10]] },
      });
  });
  await page.getByTestId("session-scoreboard").click();
  await expect(page.getByTestId("published-count")).toHaveText("29/30 published");
  const cells = page.getByTestId("round-score-1").getByRole("cell");
  await expect(cells).toHaveCount(33);
  await expect(cells.first()).toHaveText("2");
  await expect(cells.last()).toHaveText("0");
  await expect(page.getByTestId("round-score-2").getByRole("cell").last()).toHaveText("290");
  await expect(cells.nth(2)).toHaveAttribute("title", "Joined later");
  await expect(page.getByText("Puzzle details")).toHaveCount(0);
  await expect(page.getByText("All puzzles", { exact: true })).toHaveCount(0);
  await expect(cells.nth(3)).toHaveText("—");
  const scroll = page.getByTestId("score-scroll");
  const visibleColumn = (n: number) =>
    scroll.evaluate((el, index) => {
      const cells = [...el.querySelectorAll("tbody tr:first-child td")].map((td) =>
        td.getBoundingClientRect(),
      );
      const col = cells[index + 1];
      const name = cells[1],
        total = cells.at(-1);
      return !!col && !!name && !!total && col.left >= name.right - 1 && col.right <= total.left + 1;
    }, n);
  await expect.poll(() => visibleColumn(30), { timeout: 2000 }).toBe(true);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.getByLabel("Puzzle round").selectOption("2");
  await expect.poll(() => visibleColumn(2), { timeout: 2000 }).toBe(true);
  await page.getByLabel("Puzzle round").selectOption("21");
  await expect.poll(() => visibleColumn(21), { timeout: 2000 }).toBe(true);
  await scroll.evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
  });
  await expect.poll(() => scroll.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  await expect(cells.nth(1)).toBeInViewport({ ratio: 0.95 });
  await expect(cells.last()).toBeInViewport({ ratio: 0.95 });
});
test("loads only Made by you and previews privately, leaving both boards intact", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await startSession(page, "/?madepuzzles=sample");
  await page.getByRole("button", { name: "Clear board" }).click();
  await mode(page).getByText("Proper mode").click();
  await clickMove(page, "e2", "e4");
  await mode(page).getByText("Puzzles").click();
  await page.getByRole("button", { name: "Made by you", exact: true }).click();
  await page.getByRole("button", { name: "Back rank", exact: true }).click();
  await expect.poll(() => boardPlacement(page)).toBe("3r2k1/5ppp/8/8/8/4R3/5PPP/6K1");
  await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
  await expect(page.getByTestId("round-start")).toBeEnabled();
  await expect(page.getByRole("button", { name: "Save in your puzzle" })).toHaveCount(0);
  await page.getByTestId("round-start").click();
  await expect(page.getByTestId("round-end")).toBeVisible();
  await mode(page).getByText("Free mode").click();
  await expect.poll(() => boardPlacement(page)).toBe("8/8/8/8/8/8/8/8");
  await mode(page).getByText("Proper mode").click();
  await expect(page.getByTestId("session-status")).toHaveText("Black to move");
  await mode(page).getByText("Puzzles").click();
  await page.getByTestId("round-end").click();
  await page.getByTestId("round-reveal").click();
  await dragMove(page, "d8", "d1");
  await expect.poll(() => boardPlacement(page)).toBe("3r2k1/5ppp/8/8/8/4R3/5PPP/6K1");
  await drawArrow(page, "d8", "d1");
  await expect(greenArrows(page)).toHaveCount(1);
  await page.keyboard.press("ArrowRight");
  await expect(greenArrows(page)).toHaveCount(0);
  await expect.poll(() => boardPlacement(page)).toBe("6k1/5ppp/8/8/8/4R3/5PPP/3r2K1");
  // Holding a right-drag across a step must not draw on the next position.
  const box = await page.locator("cg-board").boundingBox();
  if (!box) throw new Error("Missing review board");
  await page.mouse.move(box.x + box.width / 3, box.y + box.height / 3);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(box.x + (box.width * 2) / 3, box.y + (box.height * 2) / 3, { steps: 8 });
  await expect(greenArrows(page)).toHaveCount(1);
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => boardPlacement(page)).toBe("3r2k1/5ppp/8/8/8/4R3/5PPP/6K1");
  await page.mouse.up({ button: "right" });
  await expect(greenArrows(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Last move" }).click();
  await expect.poll(() => boardPlacement(page)).toBe("6k1/5ppp/8/8/8/8/5PPP/4r1K1");
  await page.getByRole("button", { name: "New puzzle" }).click();
  await expect(page.getByTestId("round-create")).toBeVisible();
});
test("uses a new puzzle without saving and can optionally save once without replacing a library draft", async ({
  page,
}) => {
  await startSession(page);
  await mode(page).getByText("Puzzles").click();
  await page.getByTestId("round-create").click();
  await expect(page.getByLabel("FEN", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "From the Analysis board" })).toHaveCount(0);
  await page
    .getByLabel("FEN", { exact: true })
    .fill("r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4");
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.getByRole("button", { name: "Clear board" }).click();
  await expect(page.getByRole("button", { name: "Next: play the solution" })).toBeDisabled();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.getByRole("button", { name: "Next: play the solution" }).click();
  await expect(page.getByTestId("round-use")).toBeDisabled();
  await clickMove(page, "h5", "f7");
  await page.getByRole("button", { name: "Take back" }).click();
  await expect(page.getByTestId("round-use")).toBeDisabled();
  await clickMove(page, "h5", "f7");
  await page.getByTestId("round-use").click();
  await page.getByRole("button", { name: "Change puzzle" }).click();
  await page.getByRole("button", { name: "Made by you", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Back to puzzle" }).click({ timeout: 3000 });
  await expect(page.getByTestId("round-save")).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Main" });
  const library = async () => {
    await nav.getByRole("link", { name: "Puzzles", exact: true }).click();
    await page.getByRole("tab", { name: "Made by you" }).click();
  };
  await library();
  await expect(page.getByTestId("custom-puzzles-empty")).toBeVisible();
  await page.getByRole("button", { name: "New puzzle" }).click();
  await expect(page.getByRole("button", { name: "From the Analysis board" })).toBeVisible();
  await nav.getByRole("link", { name: "Sessions" }).click();
  await page.getByRole("button", { name: "Save in your puzzle" }).click();
  await page.getByLabel("Puzzle name").fill("Class mate");
  await page.getByTestId("round-confirm-save").click();
  await expect(page.getByTestId("round-save")).toHaveCount(0);
  await page.getByTestId("round-start").click();
  await library();
  await expect(page.getByTestId("editor-step")).toHaveText(/Step 1/);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByTestId("custom-puzzle-row")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Class mate", exact: true })).toBeVisible();
});
test("keeps a copied round and its timer preset when the original is deleted", async ({ page }) => {
  await page.clock.install();
  await startSession(page, "/?madepuzzles=sample&class=two");
  await mode(page).getByText("Puzzles").click();
  await page.getByRole("button", { name: "Made by you", exact: true }).click();
  await page.getByRole("button", { name: "Back rank", exact: true }).click();
  await page.getByLabel("Goal", { exact: true }).selectOption({ label: "Find checkmate" });
  await page.getByLabel("Motif at review").selectOption({ label: "Back rank" });
  const timer = page.getByLabel("Time", { exact: true });
  await expect(timer.locator("option")).toHaveText(["1 minute", "3 minutes", "5 minutes", "10 minutes"]);
  await timer.selectOption("180");
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("link", { name: "Puzzles", exact: true }).click();
  await page.getByRole("tab", { name: "Made by you" }).click();
  const original = page.getByTestId("custom-puzzle-row").filter({ hasText: "Back rank" });
  await original.getByRole("button", { name: "Puzzle menu" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByTestId("delete-confirm").getByRole("button", { name: "Delete" }).click();
  await expect(original).toHaveCount(0);
  await nav.getByRole("link", { name: "Sessions" }).click();
  await expect(timer).toHaveValue("180");
  await expect(page.getByTestId("board-above")).toContainText("Find checkmate");
  await page.getByTestId("round-start").click();
  await expect(page.getByTestId("round-clock")).toBeVisible();
  await expect(page.getByTestId("board-footer").getByRole("button", { name: "End round" })).toBeVisible();
  // The round ends a second after zero: an answer on its way still counts.
  await page.clock.fastForward(181_000);
  await expect(page.getByTestId("round-reveal")).toBeVisible();
  await page.getByRole("button", { name: "View results" }).click();
  const title = page.getByRole("columnheader", { name: "Session total" });
  expect(
    await title.evaluate((el) => el.clientHeight < 2 * Number.parseFloat(getComputedStyle(el).lineHeight)),
  ).toBe(true);
  await page.getByTestId("score-details").click();
  await expect(page.getByTestId("round-score-1").getByRole("cell")).toHaveText([
    "1",
    "Ravi",
    "No attempt",
    "0",
    "0",
    "0",
    "—",
    "0",
    "0",
  ]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Publish scores" }).click();
  await expect(page.getByText("Results published")).toBeVisible();
  await expect(panel(page).getByText("Back rank")).toHaveCount(0);
  await page.getByTestId("round-reveal").click();
  await expect(panel(page).getByText("Back rank")).toBeVisible();
  await page.getByRole("button", { name: "Last move" }).click();
  await expect(page.getByTestId("round-line")).toContainText("Rxe1#");
  await expect(page.getByTestId("board-above")).toContainText("Checkmate — Black wins");
});
test("keeps 25 tied results in a centred scoreboard and offers another puzzle after review", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await startSession(page, "/?madepuzzles=sample&class=full");
  await mode(page).getByText("Puzzles").click();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Made by you").click();
  await button("Mate on f7").click();
  await button("Start puzzle").click();
  await expect(button("New puzzle")).toHaveCount(0);
  await button("End round").click();
  await expect(button("New puzzle")).toBeInViewport();
  await expect(page.getByTestId("session-person").first()).toBeInViewport();
  await expect(panel(page).locator("table")).toHaveCount(0);
  await button("View results").click();
  const dialog = page.getByRole("dialog", { name: /^Puzzle results/ });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("published-count")).toHaveText("0/1 published");
  await expect(dialog.getByRole("columnheader")).toHaveText(["Rank", "Student", "Puzzle 1", "Session total"]);
  await dialog.getByTestId("score-details").click();
  await expect(dialog.getByRole("columnheader")).toHaveText([
    "Rank",
    "Student",
    "Result",
    "Attempts",
    "Mistakes",
    "Hints",
    "Time",
    "Puzzle 1",
    "Session total",
  ]);
  await expect(dialog.locator("tbody tr")).toHaveCount(25);
  await expect(dialog.locator("tbody tr td:first-child")).toHaveText(Array(25).fill("1"));
  await expect
    .poll(() =>
      page.evaluate(() => {
        const box = document.querySelector('[role="dialog"]')?.getBoundingClientRect();
        return (
          !!box &&
          Math.abs(box.left + box.right - window.innerWidth) <= 3 &&
          box.left >= 0 &&
          box.right <= window.innerWidth
        );
      }),
    )
    .toBe(true);
  await button("Close results").click();
  await expect(dialog).toHaveCount(0);
  await button("Publish scores").click();
  await button("Reveal solution").click();
  await page.keyboard.press("End");
  await expect(page.getByTestId("round-line")).toHaveText("Qxf7#");
  await button("New puzzle").click();
  await expect(button("Create puzzle")).toBeVisible();
  await button("Made by you").click();
  await button("Back rank").click();
  await button("Start puzzle").click();
  await expect(button("New puzzle")).toHaveCount(0);
  await expect(button("View results")).toHaveCount(0);
});
test("keeps code and end icons in the lower right, even with a full class", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await startSession(page, "/?class=full");
  await mode(page).getByText("Proper mode").click();
  await expect(page.getByTestId("session-person")).toHaveCount(26);
  await expect(page.getByTestId("session-count")).toHaveText("25 of 25 students");
  const actions = page.getByTestId("session-actions");
  await expect(actions.getByRole("button")).toHaveCount(3);
  const end = actions.getByRole("button", { name: "End session" });
  const show = actions.getByRole("button", { name: "Show code" });
  for (const button of [show, end]) {
    await expect(button.locator("svg")).toBeVisible();
    await expect(button).toHaveText("");
  }
  const bottomRight = () =>
    end.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const panel = el.closest('[data-testid="session-panel"]')?.getBoundingClientRect();
      return (
        !!panel &&
        panel.right - r.right < 20 &&
        panel.bottom - r.bottom < 20 &&
        r.right <= panel.right &&
        r.bottom <= panel.bottom
      );
    });
  await expect.poll(bottomRight).toBe(true);
  await page.getByTestId("session-person").last().scrollIntoViewIfNeeded();
  await expect.poll(bottomRight).toBe(true);
  await show.click();
  await expect(page.getByTestId("session-code-text")).toHaveText("7KQ2-M9XA-3FD8");
  await page.getByTestId("session-done").click();
  await end.click();
  await expect(page.getByTestId("session-start")).toBeVisible();
});

test("wraps a long student line and scrolls the latest move into view", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await openApp(page, "/?class=long-line");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sessions" }).click();
  await page.getByTestId("session-code-input").fill("7KQ2M9XA3FD8");
  await page.getByTestId("session-join").click();
  const moves = panel(page).getByRole("region", { name: "Moves" });
  const last = moves.locator("[data-current]");
  await expect(last).toHaveText("Ng8");
  await expect(last).toBeInViewport({ ratio: 0.98 });
  await expect
    .poll(() => moves.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.clientHeight > 140))
    .toBe(true);
  await expect(page.getByTestId("session-person").first()).toBeInViewport();
});

test("late students see the selected line as read-only moves above Participants", async ({ page }) => {
  await openApp(page, "/?class=line");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sessions" }).click();
  await page.getByTestId("session-code-input").fill("7KQ2M9XA3FD8");
  await page.getByTestId("session-join").click();
  const region = panel(page).getByRole("region", { name: "Moves" });
  await expect(region).toBeVisible();
  expect((await region.textContent())?.replace(/\s/g, "")).toBe("1.e4c52.Nf3");
  await expect(region.locator("[data-current]")).toHaveText("Nf3");
  await expect(region.getByRole("button")).toHaveCount(0);
  await expect
    .poll(() =>
      region.evaluate(
        (el) =>
          el.getBoundingClientRect().bottom <=
          (document.querySelector('[data-testid="session-count"]')?.getBoundingClientRect().top ?? 0),
      ),
    )
    .toBe(true);
  const actions = page.getByTestId("session-actions");
  await expect(actions.getByRole("button")).toHaveCount(2);
  await expect(actions.getByRole("button", { name: "Leave session" })).toBeVisible();
  await mode(page).getByText("Free mode").click();
  await expect(region).toHaveCount(0);
  await mode(page).getByText("Proper mode").click();
  await expect(region.locator("[data-current]")).toHaveText("Nf3");
});

test.describe("a session's free board", () => {
  test("any piece to any square, no rules: White twice, a king two squares without its rook, no en passant", async ({
    page,
  }) => {
    await startSession(page);
    await expect.poll(() => boardPlacement(page)).toBe(START);
    await dragMove(page, "e2", "e4");
    await dragMove(page, "e4", "e5"); // White again: no turns
    await expect.poll(() => boardPlacement(page)).toBe("rnbqkbnr/pppppppp/8/4P3/8/8/PPPP1PPP/RNBQKBNR");
    await expect.poll(() => lastChange(page)).toEqual(["e4", "e5"]);
    // A king moved two squares next to its rook stays where it is put; the rook does not move.
    await page.getByRole("button", { name: "Clear board" }).click();
    await dragFromPalette(page, "White king", "e1");
    await dragFromPalette(page, "White rook", "h1");
    await dragMove(page, "e1", "g1");
    await expect.poll(() => boardPlacement(page)).toBe("8/8/8/8/8/8/8/6KR");
    // A pawn's diagonal step onto an empty square takes nothing beside it.
    await dragFromPalette(page, "White pawn", "e5");
    await dragFromPalette(page, "Black pawn", "d5");
    await dragMove(page, "e5", "d6");
    await expect.poll(() => boardPlacement(page)).toBe("8/8/3P4/3p4/8/8/8/6KR");
  });

  test("pieces come on from the palettes and off the board; Undo, Redo, Start position, Clear board, End session", async ({
    page,
  }) => {
    await startSession(page);
    await dragFromPalette(page, "White queen", "d4");
    await expect.poll(() => boardPlacement(page)).toBe("rnbqkbnr/pppppppp/8/8/3Q4/8/PPPPPPPP/RNBQKBNR");
    await expect.poll(() => lastChange(page)).toEqual(["d4"]);
    // A rook dropped on the rook already there changes nothing: the last change shown stays (once
    // the board has drawn the drop).
    await dragFromPalette(page, "White rook", "a1");
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    expect(await lastChange(page)).toEqual(["d4"]);
    await dragOffBoard(page, "a1", panel(page));
    await expect.poll(() => boardPlacement(page)).toBe("rnbqkbnr/pppppppp/8/8/3Q4/8/PPPPPPPP/1NBQKBNR");
    await page.getByRole("button", { name: "Undo" }).click();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => boardPlacement(page)).toBe(START);
    await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
    await page.getByRole("button", { name: "Redo" }).click();
    await expect.poll(() => boardPlacement(page)).toBe("rnbqkbnr/pppppppp/8/8/3Q4/8/PPPPPPPP/RNBQKBNR");
    await page.getByRole("button", { name: "Clear board" }).click();
    await expect.poll(() => boardPlacement(page)).toBe("8/8/8/8/8/8/8/8");
    await page.getByRole("button", { name: "Start position" }).click();
    await expect.poll(() => boardPlacement(page)).toBe(START);
    await page.getByTestId("session-end").click();
    await expect(page.getByTestId("sessions-start")).toBeVisible();
  });

  test("what is kept follows the board: a piece taken off just after a move, a picked piece clicked on, Flip, Redo after a new change", async ({
    page,
  }) => {
    await startSession(page);
    await dragMove(page, "e2", "e4");
    await expect.poll(() => lastChange(page)).toEqual(["e2", "e4"]);
    // Taken off just after a move: that change is the piece taken off, not the move again.
    await dragOffBoard(page, "a1", panel(page));
    const noRook = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/1NBQKBNR";
    await expect.poll(() => boardPlacement(page)).toBe(noRook);
    await expect.poll(() => kept(page)).toBe(noRook);
    await expect.poll(() => lastChange(page)).toEqual([]);
    await dragMove(page, "d2", "d4");
    await expect.poll(() => kept(page)).toBe("rnbqkbnr/pppppppp/8/8/3PP3/8/PPP2PPP/1NBQKBNR");
    // Selecting a piece places one copy. The next click is a normal board click.
    const knight = page.getByRole("button", { name: "Black knight", exact: true });
    const before = await panel(page).textContent();
    await knight.click();
    await expect(knight).toHaveAttribute("aria-pressed", "true");
    expect(await panel(page).textContent()).toBe(before);
    await clickSquare(page, "e5");
    await expect(knight).toHaveAttribute("aria-pressed", "false");
    await clickSquare(page, "c5");
    const withKnight = "rnbqkbnr/pppppppp/8/4n3/3PP3/8/PPP2PPP/1NBQKBNR";
    await expect.poll(() => kept(page)).toBe(withKnight);
    await expect.poll(() => boardPlacement(page)).toBe(withKnight);
    // Flipped, Black is at the bottom, and a piece still goes where it is dragged.
    await page.getByRole("button", { name: "Flip board" }).click();
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await dragMove(page, "e5", "f3");
    await expect.poll(() => kept(page)).toBe("rnbqkbnr/pppppppp/8/8/3PP3/5n2/PPP2PPP/1NBQKBNR");
    // Undo, then a new change: nothing is left to redo.
    await page.getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => kept(page)).toBe(withKnight);
    await expect(page.getByRole("button", { name: "Redo" })).toBeEnabled();
    await dragMove(page, "e5", "g4");
    await expect.poll(() => kept(page)).toBe("rnbqkbnr/pppppppp/8/8/3PP1n1/8/PPP2PPP/1NBQKBNR");
    await expect(page.getByRole("button", { name: "Redo" })).toBeDisabled();
  });

  test("the mode switch is centred above the board and the controls fit at normal and minimum size", async ({
    page,
  }) => {
    await startSession(page);
    for (const { width, height, wideFont } of [
      { width: 1280, height: 820, wideFont: false },
      { width: 900, height: 600, wideFont: false },
      { width: 900, height: 600, wideFont: true },
    ]) {
      // Linux runners can use a wider system font than the development machine.
      if (wideFont)
        await page.addStyleTag({
          content: ':root { --mantine-font-family: "DejaVu Sans", sans-serif !important; }',
        });
      await page.setViewportSize({ width, height });
      await expect(mode(page)).toBeVisible();
      const button = await mode(page).boundingBox();
      const board = await page.getByTestId("board").boundingBox();
      const top = await page.getByRole("group", { name: "Black pieces" }).boundingBox();
      if (!button || !board || !top) throw new Error("Missing session mode, board or palette");
      expect(Math.abs(button.x + button.width / 2 - (board.x + board.width / 2))).toBeLessThanOrEqual(1);
      expect(button.y + button.height).toBeLessThanOrEqual(top.y);
      expect(await editorBoardProblems(page)).toEqual([]);
    }
  });

  test("12 circles and arrows share a limit, and erasing one makes room", async ({ page }) => {
    await startSession(page);
    const circles = page.locator('svg.cg-shapes circle[stroke="#15781B"]');
    for (const rank of "12")
      for (const file of "abcdef") {
        await drawArrow(page, file + rank, file + rank);
      }
    const warning = page.getByText("Only 12 annotations at a time on the board.");
    await expect(circles).toHaveCount(12);
    await expect(warning).toHaveCount(0);
    await drawArrow(page, "a5", "a6");
    await expect(greenArrows(page)).toHaveCount(0);
    await expect(circles).toHaveCount(12);
    await expect(warning).toBeVisible();
    await drawArrow(page, "a1", "a1");
    await expect(circles).toHaveCount(11);
    await expect(warning).toHaveCount(0);
    await drawArrow(page, "a5", "a6");
    await expect(greenArrows(page)).toHaveCount(1);
  });

  test("arrows survive a mode switch and disappear on the next board change", async ({ page }) => {
    await startSession(page);
    const arrows = greenArrows(page);
    const switchModesAndBack = async () => {
      await mode(page).getByText("Proper mode").click();
      await expect(page.getByTestId("session-status")).toHaveText("White to move");
      await expect(arrows).toHaveCount(0);
      await mode(page).getByText("Free mode").click();
      await expect.poll(() => kept(page)).not.toBeNull();
    };
    await drawArrow(page, "e2", "e4");
    await expect(arrows).toHaveCount(1);
    await switchModesAndBack();
    await expect(arrows).toHaveCount(1);
    // A change of the board takes the arrows away (Clear board, then Undo): they never come back.
    await page.getByRole("button", { name: "Clear board" }).click();
    await expect(arrows).toHaveCount(0);
    await drawArrow(page, "d2", "d4");
    await expect(arrows).toHaveCount(1);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => kept(page)).toBe(START);
    await expect(arrows).toHaveCount(0);
    await switchModesAndBack();
    await expect(arrows).toHaveCount(0);
  });
});

test.describe("Proper mode", () => {
  const current = (page: Page) => page.locator('[aria-label="Moves"] [data-current]');
  const move = async (page: Page, from: string, to: string, san: string) => {
    await clickMove(page, from, to);
    await expect(current(page)).toHaveText(san);
  };
  test.beforeEach(async ({ page }) => {
    await startSession(page);
    await mode(page).getByText("Proper mode").click();
    await expect(page.getByTestId("session-status")).toHaveText("White to move");
  });

  test("holds the last finished evaluation instead of centring the bar between moves", async ({ page }) => {
    await move(page, "e2", "e4", "e4");
    await move(page, "e7", "e5", "e5");
    await move(page, "d1", "h5", "Qh5");
    await move(page, "b8", "c6", "Nc6");
    await move(page, "h5", "e5", "Qxe5+");
    await move(page, "c6", "e5", "Nxe5");
    const bar = page.getByTestId("eval-bar");
    const badge = page.getByTestId("board").locator("[data-quality]");
    await expect(badge).toHaveAttribute("data-square", "e5");
    await expect(bar).toHaveAttribute("aria-valuetext", "-8.0");
    // Both positions have the same material score. No intermediate
    // changes to the label or the height should be visible.
    await bar.evaluate((el) => {
      const watch = new MutationObserver(() => el.setAttribute("data-eval-changed", "yes"));
      watch.observe(el, { attributes: true, attributeFilter: ["aria-valuetext", "aria-valuenow"] });
    });
    await move(page, "d2", "d4", "d4");
    await expect(badge).toHaveAttribute("data-square", "d4");
    await expect(bar).toHaveAttribute("aria-valuetext", "-8.0");
    await expect(bar).not.toHaveAttribute("data-eval-changed", "yes");
  });

  test("shows private engine choices, the evaluation and the last move's badge, with controls below", async ({
    page,
  }) => {
    const toolbar = page.getByTestId("board-footer");
    const reset = toolbar.getByRole("button", { name: "Reset board" });
    const top = toolbar.getByRole("button", { name: "Top 3 moves" });
    const shareEval = toolbar.getByRole("button", { name: "Share evaluation bar" });
    const shareMarks = toolbar.getByRole("button", { name: "Share move feedback" });
    const bar = page.getByTestId("eval-bar");
    await expect(bar).toBeVisible();
    await expect(reset).toBeVisible();
    await expect(page.getByTestId("session-top-moves")).toHaveCount(0);
    for (const btn of [top, shareEval, shareMarks])
      await expect(btn).toHaveAttribute("aria-pressed", "false");
    await top.click();
    const choices = page.getByTestId("session-candidate");
    await expect(choices).toHaveCount(3);
    await expect(choices.first()).toContainText("a3");
    await expect(page.getByTestId("engine-lines")).toHaveCount(0);
    await move(page, "a2", "a3", "a3");
    const badge = page.getByTestId("board").locator("[data-quality]");
    await expect(badge).toHaveAttribute("data-quality", "best");
    await expect(badge).toHaveAttribute("data-square", "a3");
    await expect(choices.first()).toContainText("a5");
    await drawArrow(page, "c7", "c5");
    await shareMarks.click();
    await shareEval.click();
    await shareMarks.click();
    await expect(shareMarks).toHaveAttribute("aria-pressed", "false");
    await expect(shareEval).toHaveAttribute("aria-pressed", "true");
    await expect(badge).toHaveCount(1);
    await expect(greenArrows(page)).toHaveCount(1);
    await mode(page).getByText("Free mode").click();
    await expect(bar).toHaveCount(0);
    await expect(choices).toHaveCount(0);
    await mode(page).getByText("Proper mode").click();
    await expect(choices).toHaveCount(3);
    await expect(shareEval).toHaveAttribute("aria-pressed", "true");
    await expect(badge).toHaveCount(1);
    await top.click();
    await expect(choices).toHaveCount(0);
    await reset.click();
    await expect(badge).toHaveCount(0);
    await expect.poll(() => boardPlacement(page)).toBe(START);
    await page.setViewportSize({ width: 900, height: 600 });
    await expect
      .poll(() =>
        toolbar.evaluate((el) => {
          const frame = el.getBoundingClientRect();
          return [...el.querySelectorAll("button")].every((button) => {
            const b = button.getBoundingClientRect();
            return (
              b.top >= frame.top - 1 &&
              b.bottom <= frame.bottom + 1 &&
              b.left >= frame.left - 1 &&
              b.right <= frame.right + 1
            );
          });
        }),
      )
      .toBe(true);
  });

  test("keeps the selected move highlighted on hover", async ({ page }) => {
    await move(page, "e2", "e4", "e4");
    const selected = current(page);
    const colour = () => selected.evaluate((el) => getComputedStyle(el).backgroundColor);
    const active = await colour();
    await selected.hover();
    expect(await colour()).toBe(active);
  });

  test("centres the three suggestions below the board and above the toolbar at minimum size", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 600 });
    await page.getByRole("button", { name: "Top 3 moves" }).click();
    const strip = page.getByTestId("board-below").getByTestId("session-top-moves");
    await expect(strip.getByTestId("session-candidate")).toHaveCount(3);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const rect = (name: string) =>
            document.querySelector(`[data-testid="${name}"]`)?.getBoundingClientRect();
          const board = rect("board"),
            row = rect("session-top-moves"),
            toolbar = rect("board-footer");
          if (!board || !row || !toolbar) return false;
          return (
            row.top >= board.bottom &&
            row.bottom <= toolbar.top &&
            Math.abs(row.left + row.right - board.left - board.right) < 2 &&
            Array.from(document.querySelectorAll('[data-testid="session-candidate"]')).every((el) => {
              const r = el.getBoundingClientRect();
              return (
                r.left >= board.left - 1 &&
                r.right <= board.right + 1 &&
                r.top >= row.top - 1 &&
                r.bottom <= row.bottom + 1 &&
                el.scrollWidth <= el.clientWidth + 1
              );
            })
          );
        }),
      )
      .toBe(true);
    await expect(page.getByTestId("session-person").first().locator("piece")).toHaveCount(0);
    for (const name of ["Share evaluation bar", "Flip board"]) {
      const button = page.getByTestId("board-footer").getByRole("button", { name });
      await button.hover();
      const hint = page.getByRole("tooltip").filter({ hasText: name });
      await expect(hint).toBeVisible();
      await expect
        .poll(() =>
          hint.evaluate((el) => {
            const bounds = el.getBoundingClientRect();
            const row = document.querySelector('[data-testid="session-top-moves"]');
            return !!row && bounds.top >= row.getBoundingClientRect().bottom && bounds.bottom <= innerHeight;
          }),
        )
        .toBe(true);
    }
  });

  test("enforces turns, renders checkmate and plays the normal move sounds", async ({ page }) => {
    await clickMove(page, "e7", "e5");
    await clickMove(page, "e2", "e5");
    await expect.poll(() => boardPlacement(page)).toBe(START);
    await move(page, "f2", "f3", "f3");
    await move(page, "e7", "e5", "e5");
    await move(page, "g2", "g4", "g4");
    await move(page, "d8", "h4", "Qh4#");
    await expect(page.getByTestId("session-status")).toHaveText("Checkmate — Black wins");
    await expect(page.locator("cg-board square.check")).toHaveCount(1);
    await expect
      .poll(() => page.evaluate(() => window.__eighthRankE2e?.soundsPlayed().map((s) => s.kind)))
      .toEqual(["move", "move", "move", "checkmate"]);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.getByTestId("session-status")).toHaveText("Black to move");
    await page.getByRole("button", { name: "Forward" }).click();
    await expect(current(page)).toHaveText("Qh4#");
  });

  test("keeps one replacement line and drawings while flipping, switching boards and visiting Analysis", async ({
    page,
  }) => {
    await move(page, "e2", "e4", "e4");
    await move(page, "e7", "e5", "e5");
    await page.keyboard.press("ArrowLeft");
    await expect(current(page)).toHaveText("e4");
    await move(page, "c7", "c5", "c5");
    await drawArrow(page, "g1", "f3");
    await expect(greenArrows(page)).toHaveCount(1);
    await page.getByRole("button", { name: "Flip board" }).click();
    await mode(page).getByText("Free mode").click();
    await expect.poll(() => kept(page)).toBe(START);
    await expect(greenArrows(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Clear board" }).click();
    const nav = page.getByRole("navigation", { name: "Main" });
    await nav.getByRole("link", { name: "Analysis", exact: true }).click();
    await expect.poll(() => boardPlacement(page)).toBe(START);
    await nav.getByRole("link", { name: "Sessions" }).click();
    await mode(page).getByText("Proper mode").click();
    await expect(current(page)).toHaveText("c5");
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await expect(greenArrows(page)).toHaveCount(1);
    const moves = page.locator('[aria-label="Moves"]');
    await expect(moves.locator("button")).toHaveText(["e4", "c5"]);
    await expect(moves).not.toContainText("(");
    await moves.getByText("e4", { exact: true }).click();
    await expect(current(page)).toHaveText("e4");
    await page.keyboard.press("ArrowRight");
    await expect(current(page)).toHaveText("c5");
    await expect(greenArrows(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Reset board" }).click();
    await expect.poll(() => boardPlacement(page)).toBe(START);
    await expect(page.locator("[data-node]")).toHaveCount(0);
    await mode(page).getByText("Free mode").click();
    await expect.poll(() => kept(page)).toBe("8/8/8/8/8/8/8/8");
  });

  test("clears a selected piece when stepping back and on reset, even at the start", async ({ page }) => {
    // Chessground keeps unused squares hidden for the next selection.
    const selected = page.locator("cg-board square.selected:visible");
    const selectKnight = async () => {
      await clickSquare(page, "g1");
      await expect(selected).toHaveCount(1);
    };
    const newBoard = page.getByRole("button", { name: "Reset board" });
    await move(page, "e2", "e4", "e4");
    await move(page, "e7", "e5", "e5");
    await selectKnight();
    await newBoard.click();
    await expect(selected).toHaveCount(0);
    await clickSquare(page, "f3");
    await expect.poll(() => boardPlacement(page)).toBe(START);
    await selectKnight();
    await newBoard.click();
    await expect(selected).toHaveCount(0);
    await move(page, "e2", "e4", "e4");
    await move(page, "e7", "e5", "e5");
    await page.keyboard.press("ArrowLeft");
    await expect(current(page)).toHaveText("e4");
    await move(page, "c7", "c5", "c5");
    await selectKnight();
    await page.locator('[aria-label="Moves"]').getByText("e4", { exact: true }).click();
    await expect(selected).toHaveCount(0);
  });

  test("cancels a promotion cleanly and lets the teacher underpromote", async ({ page }) => {
    for (const [from, to, san] of [
      ["a2", "a4", "a4"],
      ["h7", "h5", "h5"],
      ["a4", "a5", "a5"],
      ["h5", "h4", "h4"],
      ["a5", "a6", "a6"],
      ["h4", "h3", "h3"],
      ["a6", "b7", "axb7"],
      ["h3", "g2", "hxg2"],
    ] as const)
      await move(page, from, to, san);
    const before = await boardPlacement(page);
    await clickMove(page, "b7", "a8");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect.poll(() => boardPlacement(page)).toBe(before);
    await clickMove(page, "b7", "a8");
    await page.getByRole("button", { name: "Promote to knight" }).click();
    await expect(current(page)).toHaveText("bxa8=N");
    await expect.poll(() => boardPlacement(page)).toMatch(/^Nnbqkbnr\//);
  });
});

test("the two colour buttons fit the participants panel and transfer access, even at minimum size", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await startSession(page, "/?class=two");
  await mode(page).getByText("Proper mode").click();
  const people = page.getByTestId("session-people");
  await expect(people.getByRole("button", { name: /Play (White|Black)/ })).toHaveCount(4);
  const white = page.getByTestId("session-control-1-white");
  const black = page.getByTestId("session-control-2-black");
  await expect(white).toHaveAccessibleName("Play White · Ravi");
  await expect(white).toHaveAttribute("aria-pressed", "false");
  const off = await white.evaluate((el) => getComputedStyle(el).backgroundColor);
  await white.click();
  await black.click();
  await expect(white).toHaveAttribute("aria-pressed", "true");
  expect(await white.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(off);
  await expect(black).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("session-control-2-white").click();
  await expect(white).toHaveAttribute("aria-pressed", "false");
  expect(
    await people.evaluate(
      (p) =>
        p.scrollWidth <= p.clientWidth &&
        Array.from(p.querySelectorAll("button")).every((b) => b.offsetHeight === b.offsetWidth),
    ),
  ).toBe(true);
  await clickMove(page, "d2", "d4");
  await expect(page.getByTestId("session-status")).toHaveText("Black to move");
  await page.getByRole("button", { name: "Reset board" }).click();
  await expect(people.getByRole("button", { pressed: true })).toHaveCount(0);
});
test("tells two students with the same name apart where the teacher gives White and Black", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await startSession(page, "/?class=same-name");
  await mode(page).getByText("Proper mode").click();
  const people = page.getByTestId("session-people");
  for (const id of [1, 2]) {
    await expect(page.getByTestId(`session-control-${id}-white`)).toHaveAccessibleName(
      `Play White · Ravi (${id})`,
    );
    // The number is not cut off beside the buttons, even at minimum size.
    const name = people.getByText(`Ravi (${id})`, { exact: true });
    await expect(name).toBeVisible();
    expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
});
test("lets a teacher publish a skipped round mid-puzzle and revisit earlier solutions", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await startSession(page, "/?class=two&madepuzzles=sample");
  const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
  await mode(page).getByText("Puzzles").click();
  for (let n = 1; n <= 3; n++) {
    await click("Made by you");
    await click("Mate on f7");
    await click("Start puzzle");
    if (n === 3) break;
    await click("End round");
    if (n === 1) await click("Reveal solution");
    await click("New puzzle");
  }
  await click("Puzzle scoreboard");
  const dialog = page.getByRole("dialog", { name: /^Puzzle results/ });
  const select = dialog.getByLabel("Puzzle round");
  await expect(select).toHaveValue("2");
  await expect(dialog.getByText("Results not published")).toBeVisible();
  await expect(dialog.getByTestId("published-count")).toHaveText("0/2 published");
  await expect(dialog.getByText("View solution")).toBeVisible();
  await expect(dialog.getByTestId("share-solution")).toBeVisible();
  await expect(dialog.getByTestId("share-solution")).toHaveAccessibleName("Share solution");
  await dialog.getByRole("button", { name: "Publish scores", exact: true }).click();
  await expect(dialog.getByTestId("share-solution")).toBeVisible();
  await expect(dialog.getByText("Results not published")).toHaveCount(0);
  await expect(dialog.getByTestId("published-count")).toHaveText("1/2 published");
  await expect(dialog.getByText("All puzzles", { exact: true })).toHaveCount(0);
  await expect(page.getByTestId("round-score-1").getByRole("cell")).toHaveText(["1", "Ravi", "0", "0", "0"]);
  await click("Puzzle 1");
  await expect(select).toHaveValue("1");
  await click("View solution");
  await dialog.getByRole("button", { name: "Last move" }).click();
  await expect(dialog.getByText("Qxf7#")).toBeVisible();
  await click("Close results");
  await expect(page.getByTestId("round-clock")).toBeVisible();
  await expect(page.getByTestId("round-end")).toBeVisible();
});
test("publishing scores keeps a student's private draft and earlier solution open", async ({ page }) => {
  await openApp(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sessions" }).click();
  await page.getByTestId("session-code-input").fill("7KQ2M9XA3FD8");
  await page.getByTestId("session-join").click();
  await expect(page.getByTestId("session-follow")).toBeVisible();
  const push = (round: number, data: PuzzleData) =>
    page.evaluate((n) => window.__eighthRankE2e?.sessionPuzzle(n), { round, data });
  const start = {
    kind: "start",
    fen: `${START} w KQkq - 0 1`,
    goal: 0,
    total: 1,
    remaining: 60000,
    allowed: false,
    active: true,
    closed: false,
  } as const;
  await push(1, start);
  await push(1, { kind: "stop" });
  await push(1, { kind: "solution", fen: start.fen, line: "e2e4", notify: true });
  await page.getByTestId("chat-open-0").click();
  await page.getByTestId("session-chat-input").fill("A private question");
  await push(1, { kind: "results", scores: [[1, 10]] });
  await expect(page.getByTestId("session-chat-input")).toHaveValue("A private question");
  await expect(page.getByTestId("round-results")).toHaveCount(0);
  await page.getByRole("button", { name: "Close chat" }).click();
  await push(2, start);
  await push(2, { kind: "stop" });
  await page.getByTestId("session-scoreboard").click();
  await expect(page.getByText("Results not published", { exact: true })).toBeVisible();
  await expect(page.getByTestId("round-score-1").getByRole("cell")).toHaveText([
    "1",
    "Ravi",
    "10",
    "—",
    "10",
  ]);
  await expect(page.getByText("View solution")).toHaveCount(0);
  await page.getByLabel("Puzzle round").selectOption("1");
  await page.getByRole("button", { name: "View solution" }).click();
  await push(2, { kind: "results", scores: [[1, 8]] });
  await expect(page.getByTestId("mini-board")).toBeVisible();
  await page.getByRole("button", { name: "Back to scores" }).click();
  await expect(page.getByTestId("round-score-1").getByRole("cell")).toHaveText([
    "1",
    "Ravi",
    "10",
    "8",
    "18",
  ]);
});
test("distinguishes teacher group posts and private chat while muted", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await startSession(page, "/?class=two");
  await page.getByRole("button", { name: "Group chat" }).click();
  await page.getByRole("switch", { name: "Mute group chat" }).click();
  await expect(page.getByText("Only the teacher can post to the group.")).toBeVisible();
  const input = page.getByTestId("session-chat-input");
  await input.fill("<b>Hello class</b>");
  await input.press("Enter");
  await expect(page.getByRole("log")).toContainText("<b>Hello class</b>");
  await page.getByRole("button", { name: "Close chat" }).click();
  await page.getByRole("button", { name: "Private chat with Ravi" }).click();
  await expect(page.getByRole("log")).toBeEmpty();
  await input.fill("Good move");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("log")).toContainText("Good move");
  await page.getByRole("button", { name: "Close chat" }).click();
  await page.getByRole("button", { name: "Private chat with Meera" }).click();
  await expect(page.getByRole("log")).toBeEmpty();
});
test("the buttons beside a notice can be pressed while it shows", async ({ page }) => {
  await openApp(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sessions" }).click();
  await page.getByTestId("session-code-input").fill("7KQ2M9XA3FD8");
  await page.getByTestId("session-join").click();
  await expect(page.getByTestId("session-follow")).toBeVisible();
  await page.evaluate((data) => window.__eighthRankE2e?.sessionPuzzle({ round: 1, data }), {
    kind: "start",
    fen: `${START} w KQkq - 0 1`,
    goal: 0,
    total: 1,
    remaining: 60000,
    allowed: false,
    active: true,
    closed: false,
  } as const);
  await expect(page.getByRole("alert")).toBeVisible();
  // `trial`: would the press reach the button?
  await page.getByRole("button", { name: "Leave session" }).click({ trial: true, timeout: 1000 });
  await page.getByTestId("chat-open-group").click({ timeout: 1000 });
  await expect(page.getByRole("alert")).toBeVisible();
});

test("alerts a student once for each teacher action and opens published results", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await openApp(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sessions" }).click();
  await page.getByTestId("session-code-input").fill("7KQ2M9XA3FD8");
  await page.getByTestId("session-join").click();
  await expect(page.getByTestId("session-follow")).toBeVisible();
  const push = (data: PuzzleData, round = 1) =>
    page.evaluate((notice) => window.__eighthRankE2e?.sessionPuzzle(notice), { round, data });
  const notice = (message: string) => page.getByText(message, { exact: true });
  const chimes = () =>
    page.evaluate(() => window.__eighthRankE2e?.soundsPlayed().filter((s) => s.kind === "chime").length);
  const start = {
    kind: "start",
    fen: `${START} w KQkq - 0 1`,
    goal: 0,
    total: 1,
    remaining: 60000,
    allowed: false,
    active: true,
    closed: false,
  } as const;
  await push(start);
  await expect(notice("New puzzle. Find the best move.")).toBeVisible();
  await push(start);
  expect(await chimes()).toBe(1);
  await push({ kind: "allow", grant: 1, allowed: true });
  await expect(notice("Hints are available below your board.")).toBeVisible();
  await expect(page.getByTestId("round-hint")).toBeEnabled();
  await push({ kind: "stop" });
  await expect(notice("Round complete.")).toBeVisible();
  await expect(page.getByTestId("round-results")).toHaveCount(0);
  const scores = { kind: "results", scores: [[1, 0]] } satisfies PuzzleData;
  await push(scores);
  await expect(notice("Results published.")).toBeVisible();
  await expect(page.getByTestId("round-results")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("round-results")).toHaveCount(0);
  await push(scores);
  await expect(page.getByTestId("round-results")).toHaveCount(0);
  expect(await chimes()).toBe(4);
  // Mantine keeps the first alert mounted during its exit transition.
  await expect(notice("New puzzle. Find the best move.")).toHaveCount(0);
  await push(start, 2);
  await push(scores, 1);
  await expect(notice("New puzzle. Find the best move.")).toBeVisible();
  expect(await chimes()).toBe(5);
});
test("shows the teacher above my yellow row and keeps my colours visible after the notice expires", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await openApp(page, "/?class=both");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sessions" }).click();
  await page.getByTestId("session-code-input").fill("7KQ2M9XA3FD8");
  await page.getByTestId("session-join").click();
  const notice = page.getByText("You can now play both colours.", { exact: true });
  await expect(notice).toBeVisible();
  expect(await page.evaluate(() => window.__eighthRankE2e?.soundsPlayed().map((s) => s.kind))).toEqual([
    "chime",
  ]);
  const rows = page.getByTestId("session-person");
  await expect(rows).toHaveText(["AshaTeacher", "Ravi(Me)"]);
  await expect(rows.first().locator("piece")).toHaveCount(0);
  expect(
    await rows.nth(1).evaluate((el) => {
      const [r, g, b] =
        getComputedStyle(el)
          .backgroundColor.match(/[0-9.]+/g)
          ?.map(Number) ?? [];
      return Number(r) >= Number(g) && Number(g) > Number(b);
    }),
  ).toBe(true);
  const indicator = page.getByTestId("board-below").getByTestId("session-access");
  await expect(indicator).toHaveText("You play both colours");
  await expect(notice).toHaveCount(0, { timeout: 5000 });
  await expect(indicator).toBeVisible();
  await mode(page).getByText("Free mode").click();
  await expect(indicator).toHaveCount(0);
  await mode(page).getByText("Proper mode").click();
  await expect(indicator).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test("holds the student's dropped pawn at its destination while waiting for the shared position", async ({
  page,
}) => {
  await openApp(page, "/?class=both");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sessions" }).click();
  await page.getByTestId("session-code-input").fill("7KQ2M9XA3FD8");
  await page.getByTestId("session-join").click();
  await expect(page.getByTestId("session-owner-1-black")).toBeVisible();
  await dragMove(page, "e2", "e4");
  await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
  // Even with both colours, a student cannot play a second move until the
  // first one reaches the shared game. The confirmed board stays unchanged.
  await clickMove(page, "c7", "c5");
  await expect(page.getByTestId("session-follow")).toHaveAttribute("data-fen", START);
  await expect.poll(() => boardPlacement(page)).toBe("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR");
});

test("students can only watch the teacher's board and annotations", async ({ page }) => {
  await openApp(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sessions" }).click();
  await page.getByTestId("session-code-input").fill("7KQ2M9XA3FD8");
  await page.getByTestId("session-join").click();
  await expect(page.getByTestId("session-follow")).toBeVisible();
  const circles = page.locator('svg.cg-shapes circle[stroke="#15781B"]');
  await expect(greenArrows(page)).toHaveCount(1);
  await expect(circles).toHaveCount(1);
  await drawArrow(page, "b1", "c3");
  await drawArrow(page, "c6", "c6");
  await expect(greenArrows(page)).toHaveCount(1);
  await expect(circles).toHaveCount(1);
  await clickSquare(page, "e2");
  await dragMove(page, "d2", "d4");
  await expect(page.locator("cg-board square.selected")).toHaveCount(0);
  expect(await boardPlacement(page)).toBe(START);
  await expect(mode(page).getByRole("radio", { name: "Free mode" })).toBeChecked();
  await mode(page).getByText("Proper mode").click();
  await expect(page.getByTestId("session-teacher-mode")).toHaveText("Free mode");
  await expect(page.getByTestId("session-status")).toHaveText("White to move");
  await expect(greenArrows(page)).toHaveCount(0);
  await clickMove(page, "e2", "e4");
  await drawArrow(page, "g1", "f3");
  await expect(greenArrows(page)).toHaveCount(0);
  await expect.poll(() => boardPlacement(page)).toBe(START);
  await expect(page.getByTestId("board-footer")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reset board" })).toHaveCount(0);
  await expect(page.getByTestId("eval-bar")).toHaveCount(0);
  await expect(page.getByTestId("session-top-moves")).toHaveCount(0);
  await mode(page).getByText("Free mode").click();
  await expect(greenArrows(page)).toHaveCount(1);
  await expect(circles).toHaveCount(1);
  await expect(page.getByTestId("editor-tools")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Black knight" })).toHaveCount(0);
  await expect(panel(page)).toContainText("Asha");
  await page.getByRole("button", { name: "Leave session" }).click();
  await expect(page.getByTestId("sessions-start")).toBeVisible();
});

test("Sessions lets the teacher copy the same invitation after closing the dialog", async ({ page }) => {
  await startSession(page);
  await expect(page.getByText("7KQ2-M9XA-3FD8", { exact: true })).toHaveCount(0);
  await page.getByTestId("session-show-code").click();
  await page.getByTestId("session-copy-code").click();
  await expect(page.getByTestId("session-copy-code")).toHaveText("Copied");
  expect(await page.evaluate(() => window.__eighthRankE2e?.copied())).toEqual(["7KQ2-M9XA-3FD8"]);
  await page.getByTestId("session-done").click();
  await expect(panel(page)).toContainText("0 of 25 students");
});

test("Sessions has its own address and keeps the teacher's position when navigating back", async ({
  page,
}) => {
  await startSession(page);
  await expect(page).toHaveURL(/#\/sessions$/);
  await page.getByRole("button", { name: "Clear board" }).click();
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("link", { name: "Games", exact: true }).click();
  await expect(page).toHaveURL(/#\/games$/);
  await nav.getByRole("link", { name: "Sessions" }).click();
  await expect.poll(() => boardPlacement(page)).toBe("8/8/8/8/8/8/8/8");
  await expect(page.getByText("7KQ2-M9XA-3FD8", { exact: true })).toHaveCount(0);
  await page.getByTestId("session-show-code").click();
  await expect(page.getByTestId("session-code-text")).toHaveText("7KQ2-M9XA-3FD8");
});

for (const update of ["available", "required"]) {
  test(`the ${update} update waits until the session ends`, async ({ page }) => {
    await startSession(page, `/?update=${update}&updateCheck=held`);
    await page.evaluate(() => window.__eighthRankE2e?.releaseUpdateCheck());
    await expect(page.getByTestId("update-notice")).toHaveText(`Version 0.3.1 is ${update}`);
    const dialog = page.getByRole("dialog", {
      name: update === "available" ? "8th Rank 0.3.1 is available" : "Update required",
    });
    await expect(dialog).toHaveCount(0);
    await page.getByTestId("session-end").click();
    await expect(dialog).toBeVisible();
  });
}

test("Settings waits to install an update until the session ends", async ({ page }) => {
  await startSession(page, "/?update=available&updateCheck=held");
  const updates = async () => {
    await page.getByRole("navigation", { name: "App" }).getByRole("link", { name: "Settings" }).click();
    await page.getByRole("tab", { name: "Updates" }).click();
  };
  await updates();
  await page.evaluate(() => window.__eighthRankE2e?.releaseUpdateCheck());
  const install = page.getByRole("button", { name: "Download and install" });
  await expect(install).toBeDisabled();
  await expect(page.getByText("Installing waits until you leave the session.")).toBeVisible();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sessions" }).click();
  await page.getByTestId("session-end").click();
  await updates();
  await expect(install).toBeEnabled();
});

test("Settings locks the name for a session and unlocks it after leaving", async ({ page }) => {
  await startSession(page);
  const settings = page.getByRole("navigation", { name: "App" }).getByRole("link", { name: "Settings" });
  await settings.click();
  const field = page.getByTestId("settings-player-name");
  await expect(field).toBeDisabled();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sessions" }).click();
  await page.getByTestId("session-end").click();
  await settings.click();
  await expect(field).toBeEnabled();
});
