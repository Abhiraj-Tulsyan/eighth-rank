/**
 * Learn → Theoretical draws in a real browser. The computer is the browser
 * tests' engine standing in for Stockfish: it answers with its first legal
 * move in UCI order, scored by material for the side to move, so its
 * numbers test the flow, not chess (the real Stockfish's judgement of every
 * lesson is checked in src/features/learn/draws/realEngineDraws.test.ts).
 * The theory each position teaches is named in lessons.ts.
 */
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import {
  clickMove,
  controlSizes,
  dragMove,
  expectMoves,
  openApp,
  openLearnSection,
  panelOverflow,
} from "./helpers";

async function openDraws(page: Page) {
  await openApp(page);
  await openLearnSection(page, "Theoretical draws");
  await expect(page.getByRole("list", { name: "Theoretical draws lessons" })).toBeVisible();
}

async function openLesson(page: Page, title: string) {
  await openDraws(page);
  await page
    .getByRole("list", { name: "Theoretical draws lessons" })
    .getByRole("button", { name: title, exact: true })
    .click();
  await expect(page.getByTestId("draws-lesson")).toContainText(title);
}

async function goToStep(page: Page, n: number) {
  await page
    .getByRole("list", { name: "Steps" })
    .getByRole("button", { name: new RegExp(`^Step ${n}(,|$)`) })
    .click();
  await expect(page.getByTestId("draws-counter")).toHaveText(new RegExp(`^Step ${n} /`));
}

const verdict = (page: Page) => page.getByTestId("draws-verdict");
const tryPart = (page: Page) => page.getByTestId("draws-try");
const tryMark = (page: Page) => page.getByTestId("draws-try-mark");
/** The mark drawn on the board, on the square the last move went to. */
const badge = (page: Page) => page.locator('[data-testid="board"] svg.cg-custom-svgs [data-quality]');
/** A score as the eval bar writes one: "+0.4", "-1.2", "0.0", "#3", "#-2". */
const SCORE = /[+-]\d+\.\d|(^|[^\d.])0\.0($|[^\d.])|#-?\d/;
const explanation = (page: Page) => page.getByTestId("draws-explanation");
const redArrows = (page: Page) => page.locator('[data-testid="board"] svg.cg-shapes line[stroke="#882020"]');

/** The piece on a square, as chessground draws it ("black king"), or null. */
async function pieceOn(page: Page, square: string): Promise<string | null> {
  return page
    .locator('[data-testid="board"] piece:not(.ghost)')
    .evaluateAll(
      (els, sq) =>
        (els as (HTMLElement & { cgKey: string })[])
          .find((e) => e.cgKey === sq)
          ?.className.replace(/ ?(anim|fading|dragging)/g, "") ?? null,
      square,
    );
}

/** Waits until the practice lets the learner move (the tables have answered). */
async function yourMove(page: Page) {
  await expect(page.getByTestId("draws-practice-count")).toHaveAttribute("data-your-move", "");
}

test.describe("learn: theoretical draws", () => {
  test("ten lessons, the first suggested; a read step and a question, answered by key; progress kept", async ({
    page,
  }) => {
    await openDraws(page);
    const list = page.getByRole("list", { name: "Theoretical draws lessons" });
    await expect(list.getByRole("button")).toHaveCount(10);
    await expect(list.getByRole("button").first()).toHaveAttribute("data-suggested", "");
    await expect(page.getByTestId("draws-overall")).toHaveText("0 of 10 lessons finished.");
    await list.getByRole("button", { name: "Not enough to mate", exact: true }).click();
    await expect(page.getByTestId("draws-text")).toContainText("a dead position (FIDE Laws 5.2.2)");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("draws-counter")).toHaveText("Step 2 / 7");
    // A king and a bishop cannot mate: "No".
    await page.keyboard.press("1");
    await expect(verdict(page)).toHaveAttribute("data-kind", "wrong");
    await expect(explanation(page)).toContainText("cannot mate a lone king in any position");
    await page.keyboard.press("2");
    await expect(verdict(page)).toHaveAttribute("data-kind", "right");
    await expect(page.getByRole("button", { name: "Step 2, done" })).toBeVisible();

    await page.reload();
    await expect(page.getByTestId("engine-status")).toHaveText("Stockfish 19 ready");
    await openLearnSection(page, "Theoretical draws"); // the page itself is not kept, the progress is
    await expect(list.getByRole("button", { name: "Not enough to mate", exact: true })).toContainText("2/7");
    await list.getByRole("button", { name: "Not enough to mate", exact: true }).click();
    await expect(page.getByTestId("draws-counter")).toHaveText("Step 3 / 7"); // where it was left
  });

  test("a question: moves tried for both sides are marked, no score is shown; back to the position; the answer", async ({
    page,
  }) => {
    await openLesson(page, "Queen against a pawn on the seventh");
    await goToStep(page, 2); // White: Kh8, Qh1; Black: Ke2, Pd2. Can White win?
    const back = tryPart(page).getByRole("button", { name: "Back to the position" });
    await expect(back).toBeDisabled();

    // 1.Qe1+ leaves the queen where the pawn takes it. The test engine (material after its first
    // legal move) agrees: +8 before, −9 after …dxe1=Q, 17 pawns lost: a blunder.
    await dragMove(page, "h1", "e1");
    await expect(tryMark(page)).toHaveText("Qe1+: Blunder");
    await expect(badge(page)).toHaveAttribute("data-quality", "blunder");
    await expect(badge(page)).toHaveAttribute("data-square", "e1");
    // Black's move now: the pawn takes, and becomes the piece picked. The test engine's own choice: best.
    await dragMove(page, "d2", "e1");
    await page.getByRole("button", { name: "Promote to queen" }).click();
    await expect(page.getByRole("button", { name: "Promote to queen" })).toBeHidden();
    await expect(tryMark(page)).toHaveText("dxe1=Q: Best move");
    await expectMoves(page, ["Qe1+", "dxe1=Q"]);
    const marks = tryPart(page).getByTestId("move-quality");
    await expect(marks).toHaveCount(2);
    await expect(marks.nth(0)).toHaveText("??");
    await expect(marks.nth(1)).toHaveText("★");
    await expect(badge(page)).toHaveAttribute("data-quality", "best");
    await expect.poll(() => pieceOn(page, "e1")).toBe("black queen");
    // No evaluation anywhere: no eval bar, no score as the eval bar writes one.
    await expect(page.getByTestId("eval-bar")).toHaveCount(0);
    expect(await page.locator("body").textContent()).not.toMatch(SCORE);

    await back.click();
    await expectMoves(page, []);
    await expect.poll(() => pieceOn(page, "h1")).toBe("white queen");
    await expect.poll(() => pieceOn(page, "d2")).toBe("black pawn");
    await expect.poll(() => pieceOn(page, "e1")).toBeNull();
    await expect(badge(page)).toHaveCount(0);
    await expect(back).toBeDisabled();

    // A wrong answer with a move on the board: explained, and the board back on the lesson's position.
    await clickMove(page, "h8", "g8");
    await expectMoves(page, ["Kg8"]);
    await page.keyboard.press("2");
    await expect(verdict(page)).toHaveAttribute("data-kind", "wrong");
    await expectMoves(page, []);
    await expect.poll(() => pieceOn(page, "h8")).toBe("white king");
    await page.keyboard.press("1");
    await expect(verdict(page)).toHaveAttribute("data-kind", "right");
    await expect(explanation(page)).toContainText("the queen forces the king in front of its pawn");
    // The board stays free, to follow the explanation.
    await clickMove(page, "h8", "g8");
    await expectMoves(page, ["Kg8"]);
    await expect(tryMark(page)).toHaveText(/^Kg8: /);
    expect(await page.locator("body").textContent()).not.toMatch(SCORE);
  });

  test("a dead position: the pieces move, no move is marked, and once one is tried it says why; then the answer", async ({
    page,
  }) => {
    await openLesson(page, "Not enough to mate");
    await goToStep(page, 3); // White: Ke3, Ng1; Black: Ke6. No mate by any series of moves (FIDE 5.2.2)
    await expect(tryPart(page)).toContainText("Test your idea");
    await expect(page.getByTestId("draws-try-dead")).toHaveCount(0); // not said before a move: it is the answer
    await dragMove(page, "g1", "f3");
    await expect(page.getByTestId("draws-try-dead")).toContainText(
      "Dead position: whatever either side plays, nobody can ever checkmate.",
    );
    await dragMove(page, "e6", "d5");
    await expectMoves(page, ["Nf3", "Kd5"]);
    await expect(tryPart(page).getByTestId("move-quality")).toHaveCount(0);
    await expect(badge(page)).toHaveCount(0);
    await tryPart(page).getByRole("button", { name: "Back to the position" }).click();
    await expect.poll(() => pieceOn(page, "g1")).toBe("white knight");
    await expect(page.getByTestId("draws-try-dead")).toHaveCount(0);
    await page.keyboard.press("2");
    await expect(verdict(page)).toHaveAttribute("data-kind", "right");
  });

  test("a stalemate: nothing to try, and it says so", async ({ page }) => {
    await openLesson(page, "Stalemate and perpetual check");
    await expect(page.getByTestId("draws-try-none")).toHaveText(
      "Black has no legal move here, so there is nothing to try.",
    );
    await page.keyboard.press("2");
    await expect(verdict(page)).toHaveAttribute("data-kind", "right");
  });

  test("a hold step: a losing move is put back and refuted, with the reply drawn; the holding move", async ({
    page,
  }) => {
    await openLesson(page, "King and pawn against king");
    await goToStep(page, 4); // White's king on d5: only Kd7 keeps the opposition
    await expect(page.getByTestId("draws-you-play")).toHaveText("You play Black");
    await dragMove(page, "e7", "e8");
    await expect(verdict(page)).toHaveAttribute("data-kind", "loses");
    // The test engine's reply and score (its first legal move, a pawn up).
    await expect(verdict(page)).toContainText("Stockfish: this loses (+1.0)");
    await expect(explanation(page)).toHaveText("After Ke8, Stockfish's best reply is Kc4. Try another move.");
    await expect(redArrows(page)).toHaveCount(1);
    await expect.poll(() => pieceOn(page, "e7")).toBe("black king"); // put back

    await clickMove(page, "e7", "f8");
    await expect(explanation(page)).toContainText("Stockfish preferred Kd7.");
    await clickMove(page, "e7", "d7");
    await expect(verdict(page)).toHaveAttribute("data-kind", "holds");
    await expect(verdict(page)).toContainText("Stockfish: still a draw");
    await expect(explanation(page)).toContainText("Black keeps the opposition");
    await expect(redArrows(page)).toHaveCount(0);
  });

  test("the practice: a move judged losing is answered on the board, and taken back; a holding one replied to", async ({
    page,
  }) => {
    await openLesson(page, "Rook against bishop");
    await goToStep(page, 5);
    await yourMove(page);
    await clickMove(page, "c4", "d5");
    // The test engine counts the rook against the bishop: two pawns, beyond the 1.5 margin.
    await expect(verdict(page)).toContainText("Stockfish: this loses (+2.0)");
    await expect(explanation(page)).toHaveText(
      "After Bd5, Stockfish's best reply is Ra1. Stockfish preferred Ba2.",
    );
    await expectMoves(page, ["Bd5", "Ra1"]);
    await expect(page.getByTestId("draws-practice-count")).not.toHaveAttribute("data-your-move");
    await page.getByRole("button", { name: "Take back" }).click();
    await expectMoves(page, []);
    await page.getByRole("button", { name: "Back to the lessons" }).click();

    await page.getByRole("button", { name: "King and pawn against king", exact: true }).click();
    await goToStep(page, 6);
    await yourMove(page);
    await clickMove(page, "e6", "d6");
    await expect(verdict(page)).toContainText("Stockfish: still a draw (+1.0)");
    await expect(explanation(page)).toHaveText("Kd6 keeps the draw.");
    await expectMoves(page, ["Kd6", "Kc3"]); // the test engine's first legal move
    await expect(page.getByTestId("draws-practice-count")).toHaveText("Your moves: 1 of 10");
  });

  test("the practice: a draw held (the rook pawn: the king reaches the corner and takes the pawn)", async ({
    page,
  }) => {
    await openLesson(page, "The rook pawn");
    await goToStep(page, 4);
    // Kc8 a6 Kb8 a7+ Ka8 Ka5 Kxa7 (the engine's moves are its first legal ones).
    for (const [from, to, after] of [
      ["d7", "c8", ["Kc8", "a6"]],
      ["c8", "b8", ["Kc8", "a6", "Kb8", "a7+"]],
      ["b8", "a8", ["Kc8", "a6", "Kb8", "a7+", "Ka8", "Ka5"]],
    ] as const) {
      await yourMove(page);
      await clickMove(page, from, to);
      await expectMoves(page, [...after]);
    }
    await yourMove(page);
    await clickMove(page, "a8", "a7");
    await expect(page.getByTestId("draws-practice-result")).toHaveText("Draw held · Insufficient material");
    await expect(page.getByTestId("draws-practice-count")).toHaveText("Held for 4 moves.");
    await page.getByRole("button", { name: "Finish the lesson" }).click();
    await expect(page.getByTestId("draws-end")).toContainText("End of the lesson");
    await expect(page.getByTestId("draws-end")).toContainText("Still to do: step 2, step 3.");
  });

  test("every control in the list and in a lesson is at least 24 px each way", async ({ page }) => {
    await openDraws(page);
    for (const size of await controlSizes(page, '[aria-label="Theoretical draws lessons"] button')) {
      expect(size).toBeGreaterThanOrEqual(24);
    }
    await page.getByRole("button", { name: "Rook against bishop", exact: true }).click();
    await goToStep(page, 2);
    await page.keyboard.press("2"); // a wrong answer: the reason is shown too
    await clickMove(page, "c4", "d5"); // a move tried: its list and Back to the position
    await expect(tryMark(page)).toHaveText(/^Bd5: /);
    const question = await controlSizes(page, '[data-testid="learn-panel"] button');
    expect(question.length).toBeGreaterThanOrEqual(2 + 1 + 1); // the answers, Back, the move
    for (const size of question) expect(size).toBeGreaterThanOrEqual(24);
    await goToStep(page, 4);
    // Each move is answered before the next: chessground reports a move a moment after the
    // click, and a click in that moment finds the piece not yet put back.
    await clickMove(page, "c4", "d5");
    await expect(explanation(page)).toContainText("After Bd5, Stockfish's best reply is Ra1");
    await clickMove(page, "c4", "f7");
    await expect(explanation(page)).toContainText("After Bf7+, Stockfish's best reply is Kf5");
    await expect(page.getByRole("button", { name: "Show a hint" })).toBeVisible();
    const sizes = await controlSizes(
      page,
      '[data-testid="learn-panel"] button, [data-testid="learn-panel"] input',
    );
    expect(sizes.length).toBeGreaterThanOrEqual(5 + 3);
    for (const size of sizes) expect(size).toBeGreaterThanOrEqual(24);
  });

  for (const [width, height, fontScale] of [
    [1280, 800, 1],
    [900, 600, 1], // the app's smallest window
    [1280, 800, 1.3], // a wider system font, or larger text
  ] as const) {
    test(`nothing in the Draws panel overflows its width at ${width}×${height}, text ×${fontScale}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript((scale) => {
        document.addEventListener("DOMContentLoaded", () => {
          document.documentElement.style.fontSize = `${16 * scale}px`;
        });
      }, fontScale);
      await openDraws(page);
      expect(await panelOverflow(page), "the list of lessons").toEqual([]);
      await page.getByRole("button", { name: "Queen against a pawn on the seventh", exact: true }).click();
      expect(await panelOverflow(page), "a long read step").toEqual([]);
      await goToStep(page, 2);
      await page.keyboard.press("2");
      await expect(verdict(page)).toBeVisible();
      expect(await panelOverflow(page), "a question and its reason").toEqual([]);
      for (const [from, to] of [
        ["h1", "e1"],
        ["e2", "e1"],
        ["h8", "g8"],
      ] as const) {
        const before = (await tryPart(page).locator("[data-ply]").count()) + 1;
        await clickMove(page, from, to);
        await expect(tryPart(page).locator("[data-ply]")).toHaveCount(before);
      }
      await expect(tryMark(page)).toHaveText(/^Kg8: /);
      expect(await panelOverflow(page), "a question with moves tried and marked").toEqual([]);
      await goToStep(page, 4);
      await clickMove(page, "b2", "c1");
      await expect(explanation(page)).toContainText("Try another move.");
      await clickMove(page, "b2", "c1"); // a second miss: the move Stockfish preferred is named
      await expect(explanation(page)).toContainText("Stockfish preferred Ka1.");
      expect(await panelOverflow(page), "a losing move explained").toEqual([]);
      await clickMove(page, "b2", "a1");
      await expect(verdict(page)).toHaveAttribute("data-kind", "holds");
      expect(await panelOverflow(page), "the holding move").toEqual([]);
      await page.getByRole("button", { name: "Next step" }).click();
      await yourMove(page);
      await clickMove(page, "b2", "c1");
      await expect(page.getByRole("button", { name: "Take back" })).toBeVisible();
      expect(await panelOverflow(page), "the practice, a move refuted").toEqual([]);
      await page.getByRole("button", { name: "Back to the lessons" }).click();
      await page.getByRole("button", { name: "Stalemate and perpetual check", exact: true }).click();
      await goToStep(page, 3);
      await yourMove(page);
      await clickMove(page, "e1", "f1"); // Rf1+, the desperado rook
      await expect(verdict(page)).toContainText("Stockfish: still a draw");
      expect(await panelOverflow(page), "the last practice").toEqual([]);
    });
  }
});
