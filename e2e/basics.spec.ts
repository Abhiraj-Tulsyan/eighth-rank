/**
 * Learn → Basics in a real browser: lessons done by clicking and dragging on
 * the board, wrong and illegal moves explained, the opponent's scripted
 * replies, the promotion picker, and progress kept across a reload.
 * Expected legality follows the FIDE Laws (articles named in the texts).
 */
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import {
  clickMove,
  clickSquare,
  controlSizes,
  dragMove,
  openApp,
  openLearnSection,
  panelOverflow,
} from "./helpers";

/** Opens Learn → Basics and the lesson named `title`. */
async function openLesson(page: Page, title: string) {
  await openApp(page);
  await openLearnSection(page, "Basics");
  await page
    .getByRole("list", { name: "Basics lessons" })
    .getByRole("button", { name: title, exact: true })
    .click();
  await expect(page.getByTestId("basics-lesson")).toContainText(title);
}

async function goToStep(page: Page, n: number) {
  await page
    .getByRole("list", { name: "Steps" })
    .getByRole("button", { name: new RegExp(`^Step ${n}(,|$)`) })
    .click();
  await expect(page.getByTestId("basics-counter")).toHaveText(new RegExp(`^Step ${n} /`));
}

const feedback = (page: Page) => page.getByTestId("basics-feedback");
const explanation = (page: Page) => page.getByTestId("basics-explanation");
const mark = (page: Page, kind: string) => page.locator(`[data-testid="board"] [data-mark="${kind}"]`);
const redArrows = (page: Page) => page.locator('[data-testid="board"] svg.cg-shapes line[stroke="#882020"]');

/** The piece on a square, as chessground draws it ("white rook"), or null. */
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

test.describe("learn: the basics", () => {
  test("the lessons are listed in order, the first suggested; any lesson opens, at its first step", async ({
    page,
  }) => {
    await openApp(page);
    await page.getByRole("navigation", { name: "Main" }).getByText("Learn").click();
    const list = page.getByRole("list", { name: "Basics lessons" });
    await expect(list.getByRole("button")).toHaveCount(16);
    await expect(list.getByRole("button").first()).toHaveAttribute("data-suggested", "");
    await expect(page.getByTestId("basics-overall")).toHaveText("0 of 16 lessons finished.");
    await expect(page.getByText("official FIDE Laws of Chess")).toBeInViewport({ ratio: 1 });
    await list.getByRole("button", { name: "Stalemate", exact: true }).click(); // not the suggested one: still open
    await expect(page.getByTestId("basics-lesson")).toHaveText("15. Stalemate");
    await expect(page.getByTestId("basics-counter")).toHaveText("Step 1 / 5");
    await page.getByRole("button", { name: "Back to the lessons" }).click();
    await expect(list).toBeVisible();
  });

  test("the rook: a wrong move is put back and explained; the right one, dragged, collects the star", async ({
    page,
  }) => {
    await openLesson(page, "The rook");
    await expect(page.getByTestId("basics-side-tag")).toHaveText("Seen from White");
    await expect(page.getByTestId("basics-side-strip")).toHaveAttribute("data-side", "white");
    await expect(mark(page, "star")).toHaveAttribute("data-square", "c7");

    await clickMove(page, "c2", "d3");
    await expect(feedback(page)).toHaveAttribute("data-kind", "illegal");
    await expect(explanation(page)).toContainText("never diagonally (3.3)");
    await expect.poll(() => pieceOn(page, "c2")).toBe("white rook"); // put back
    expect(await pieceOn(page, "d3")).toBeNull();

    await dragMove(page, "c2", "c7");
    await expect(feedback(page)).toHaveAttribute("data-kind", "done");
    await expect(explanation(page)).toHaveText("Straight up the c-file in one move.");
    await expect(mark(page, "star")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Step 1, done" })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("basics-counter")).toHaveText("Step 2 / 5");
    await expect(mark(page, "star")).toHaveCount(2);
  });

  test("the board turned round: the star is collected as before, and the next step starts from White's side", async ({
    page,
  }) => {
    await openLesson(page, "The rook");
    await page.getByRole("button", { name: "Flip board" }).click();
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await expect(page.getByTestId("basics-side-tag")).toHaveText("Seen from Black");
    await expect(mark(page, "star")).toHaveAttribute("data-square", "c7");
    await dragMove(page, "c2", "c7");
    await expect(feedback(page)).toHaveAttribute("data-kind", "done");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("basics-counter")).toHaveText("Step 2 / 5");
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "white");
  });

  test("two misses offer a hint: an arrow for the move", async ({ page }) => {
    await openLesson(page, "The rook");
    await goToStep(page, 4); // the pawn blocks the a-file
    await clickMove(page, "a1", "a7");
    await expect(explanation(page)).toContainText("the pawn on a4 is in the way (3.5)");
    await expect(mark(page, "cause")).toHaveAttribute("data-square", "a4");
    await expect(page.getByRole("button", { name: "Show a hint" })).toHaveCount(0);
    await clickMove(page, "a1", "b2");
    await page.getByRole("button", { name: "Show a hint" }).click();
    await expect(page.locator('[data-testid="board"] svg.cg-shapes line')).toHaveCount(1);
  });

  test("castling: an illegal castling is explained, not just put back; then the allowed side", async ({
    page,
  }) => {
    await openLesson(page, "Castling");
    await goToStep(page, 5); // the black rook on f8 attacks f1
    await dragMove(page, "e1", "g1");
    await expect(feedback(page)).toHaveAttribute("data-kind", "illegal");
    await expect(explanation(page)).toContainText(
      "The king would pass over f1, which the rook on f8 attacks",
    );
    await expect(explanation(page)).toContainText("(3.8.2.2)");
    await expect(mark(page, "cause")).toHaveAttribute("data-square", "f8");
    await expect(redArrows(page)).toHaveCount(1);
    await expect.poll(() => pieceOn(page, "e1")).toBe("white king");
    await expect.poll(() => pieceOn(page, "h1")).toBe("white rook");

    await dragMove(page, "e1", "c1");
    await expect(feedback(page)).toHaveAttribute("data-kind", "done");
    await expect.poll(() => pieceOn(page, "c1")).toBe("white king");
    await expect.poll(() => pieceOn(page, "d1")).toBe("white rook");
  });

  test("castling: the king goes to f1 and back, Black answers each time, and then castling is refused", async ({
    page,
  }) => {
    await openLesson(page, "Castling");
    await goToStep(page, 8);
    await clickMove(page, "e1", "f1");
    await expect.poll(() => pieceOn(page, "d8")).toBe("black king"); // Black's reply, by itself
    await clickMove(page, "f1", "e1");
    await expect.poll(() => pieceOn(page, "e8")).toBe("black king");
    await dragMove(page, "e1", "g1");
    await expect(feedback(page)).toHaveAttribute("data-kind", "done");
    await expect(explanation(page)).toContainText("lost the right to castle for the rest of the game");
    await expect(explanation(page)).toContainText("(3.8.2.1)");
    await expect.poll(() => pieceOn(page, "e1")).toBe("white king");
  });

  test("en passant: Black's pawn jumps two squares in reply, and the pawn takes it at once", async ({
    page,
  }) => {
    await openLesson(page, "En passant");
    await clickMove(page, "e5", "d6"); // step 1: already possible
    await expect(feedback(page)).toHaveAttribute("data-kind", "done");
    await expect.poll(() => pieceOn(page, "d5")).toBeNull(); // the captured pawn left the board
    await page.getByRole("button", { name: "Next step" }).click();

    await clickMove(page, "e1", "e2");
    await expect.poll(() => pieceOn(page, "d5")).toBe("black pawn");
    await clickMove(page, "e5", "d6");
    await expect(feedback(page)).toHaveAttribute("data-kind", "done");
    await expect.poll(() => pieceOn(page, "d6")).toBe("white pawn");
    await expect.poll(() => pieceOn(page, "d5")).toBeNull();
  });

  test("promotion with the picker: a queen is explained as not what this step needs, a knight forks", async ({
    page,
  }) => {
    await openLesson(page, "Promotion");
    await goToStep(page, 4);
    await dragMove(page, "e7", "e8");
    await page.getByRole("button", { name: "Promote to queen" }).click();
    await expect(feedback(page)).toHaveAttribute("data-kind", "wrong");
    await expect(explanation(page)).toContainText("A queen on e8 gives no check");
    await expect.poll(() => pieceOn(page, "e7")).toBe("white pawn");
    // The picker fades out: wait until it has gone, or the next check would see this one.
    await expect(page.getByRole("button", { name: "Promote to queen" })).toBeHidden();

    // Closing the picker puts the pawn back.
    await dragMove(page, "e7", "e8");
    await expect(page.getByRole("button", { name: "Promote to queen" })).toBeVisible(); // as a person would see it
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Promote to queen" })).toBeHidden();
    await expect.poll(() => pieceOn(page, "e7")).toBe("white pawn");
    await expect(feedback(page)).toHaveAttribute("data-kind", "wrong"); // nothing was played

    await dragMove(page, "e7", "e8");
    await page.getByRole("button", { name: "Promote to knight" }).click();
    await expect(feedback(page)).toHaveAttribute("data-kind", "done");
    await expect(explanation(page)).toContainText("underpromotion (3.7.3.3)");
    await expect.poll(() => pieceOn(page, "e8")).toBe("white knight");
  });

  test("check: the pinned knight still guards d4, and the king may not go there", async ({ page }) => {
    await openLesson(page, "Check");
    await goToStep(page, 4);
    await clickMove(page, "c3", "d4");
    await expect(feedback(page)).toHaveAttribute("data-kind", "illegal");
    await expect(explanation(page)).toContainText("the knight on e6 attacks it");
    await expect(explanation(page)).toContainText("it still gives check");
    await expect(mark(page, "cause")).toHaveAttribute("data-square", "e6");
    await clickMove(page, "c3", "c4");
    await expect(feedback(page)).toHaveAttribute("data-kind", "done");
  });

  test("the board, seen from Black: tapping squares, a wrong one crossed and explained", async ({ page }) => {
    await openLesson(page, "The board");
    await goToStep(page, 6);
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await expect(page.getByTestId("basics-side-tag")).toHaveText("Seen from Black");
    await clickSquare(page, "h1"); // White's corner, not Black's
    await expect(mark(page, "wrong")).toHaveAttribute("data-square", "h1");
    await expect(explanation(page)).toContainText("h1 is not your near right-hand corner");
    await clickSquare(page, "a8");
    await expect(feedback(page)).toHaveAttribute("data-kind", "done");
    await expect(mark(page, "right")).toHaveAttribute("data-square", "a8");
  });

  test("a question by number key; progress is kept after the page reloads", async ({ page }) => {
    await openLesson(page, "Draws");
    const answers = ["2", "2", "1", "2", "2", "2", "2", "2"]; // by the FIDE Laws: see each step's reason
    for (const [i, key] of answers.entries()) {
      await expect(page.getByTestId("basics-counter")).toHaveText(`Step ${i + 1} / 8`);
      await page.keyboard.press(key);
      await expect(feedback(page)).toHaveAttribute("data-kind", "done");
      await page.keyboard.press("Enter");
    }
    await expect(page.getByTestId("basics-end")).toContainText("Lesson finished");
    await page.getByRole("button", { name: "Next lesson: The board" }).click();
    await clickSquare(page, "e2");
    await clickSquare(page, "e4");
    await clickSquare(page, "e6");
    await expect(feedback(page)).toHaveAttribute("data-kind", "done");

    await page.reload();
    await expect(page.getByTestId("engine-status")).toHaveText("Stockfish 19 ready");
    await page.getByRole("navigation", { name: "Main" }).getByText("Learn").click();
    const list = page.getByRole("list", { name: "Basics lessons" });
    await expect(page.getByTestId("basics-overall")).toHaveText("1 of 16 lessons finished.");
    await expect(list.getByRole("button", { name: "Draws", exact: true })).toHaveAttribute(
      "data-finished",
      "",
    );
    await expect(list.getByRole("button", { name: "The board", exact: true })).toContainText("1/8");
    await expect(list.getByRole("button", { name: "The board", exact: true })).toHaveAttribute(
      "data-suggested",
      "",
    );
    await list.getByRole("button", { name: "The board", exact: true }).click();
    await expect(page.getByTestId("basics-counter")).toHaveText("Step 2 / 8"); // where it was left
  });

  test("every control in a lesson and in the list is at least 24 px each way", async ({ page }) => {
    await openApp(page);
    await page.getByRole("navigation", { name: "Main" }).getByText("Learn").click();
    for (const size of await controlSizes(page, '[aria-label="Basics lessons"] button')) {
      expect(size).toBeGreaterThanOrEqual(24);
    }
    await page.getByRole("button", { name: "The bishop", exact: true }).click();
    await goToStep(page, 3); // a question
    await page.keyboard.press("1"); // a wrong answer: the feedback is shown too
    const sizes = await controlSizes(
      page,
      '[data-testid="learn-panel"] button, [data-testid="learn-panel"] input',
    );
    expect(sizes.length).toBeGreaterThanOrEqual(6 + 3); // step buttons, the answers, the panel's buttons
    for (const size of sizes) expect(size).toBeGreaterThanOrEqual(24);
    await goToStep(page, 1);
    await clickMove(page, "c1", "c3");
    await clickMove(page, "c1", "c4");
    for (const size of await controlSizes(
      page,
      '[data-testid="learn-panel"] button, [data-testid="learn-panel"] input',
    )) {
      expect(size).toBeGreaterThanOrEqual(24);
    }
  });

  for (const [width, height, fontScale] of [
    [1280, 800, 1],
    [900, 600, 1], // the app's smallest window
    [1280, 800, 1.3], // a wider system font, or larger text
  ] as const) {
    test(`nothing in the Basics panel overflows its width at ${width}×${height}, text ×${fontScale}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript((scale) => {
        document.addEventListener("DOMContentLoaded", () => {
          document.documentElement.style.fontSize = `${16 * scale}px`;
        });
      }, fontScale);
      await openApp(page);
      await page.getByRole("navigation", { name: "Main" }).getByText("Learn").click();
      await expect(page.getByRole("list", { name: "Basics lessons" })).toBeVisible();
      expect(await panelOverflow(page), "the list of lessons").toEqual([]);
      await page.getByRole("button", { name: "Draws", exact: true }).click();
      await goToStep(page, 8); // the longest answers
      expect(await panelOverflow(page), "a question").toEqual([]);
      await page.keyboard.press("1");
      await expect(feedback(page)).toBeVisible();
      expect(await panelOverflow(page), "a wrong answer and its reason").toEqual([]);
      await page.getByRole("button", { name: "Back to the lessons" }).click();
      await page.getByRole("button", { name: "Castling", exact: true }).click();
      await goToStep(page, 5);
      await dragMove(page, "e1", "g1");
      await expect(feedback(page)).toBeVisible();
      expect(await panelOverflow(page), "an illegal move explained").toEqual([]);
      await clickMove(page, "e1", "c1");
      await page
        .getByRole("button", { name: "Finish the lesson" })
        .or(page.getByRole("button", { name: "Next step" }))
        .click();
      expect(await panelOverflow(page), "the next step").toEqual([]);
    });
  }
});
