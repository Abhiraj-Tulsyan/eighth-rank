import { expect, type Locator, type Page, test } from "@playwright/test";
import { clickMove } from "../helpers";
import { open, PHONES } from "./phone";

/**
 * Learn's lesson boards on a phone (#106): each can be turned round with a button
 * that is whole on the screen and big enough for a finger, on every size of phone,
 * and the lesson's title stays whole beside it.
 */

const LESSONS: [string, string, string[], "white" | "black"][] = [
  ["a Basics lesson of eight steps", "Basics", ["Castling"], "white"],
  ["a tactic's example with a long title", "Tactics and mates", ["Discovered attacks"], "white"],
  ["a tactic's puzzle", "Tactics and mates", ["Mate in 1", "Solve 10 puzzles"], "white"],
  ["an endgame", "Endgames", ["Queen vs c-pawn (draw)"], "black"],
  [
    "a draw lesson with a long title",
    "Theoretical draws",
    ["Queen against a pawn on the seventh", "Step 2"],
    "white",
  ],
];

/** What is wrong with the lesson's heading: a word broken in two, or something over its edge. */
function badHeading(heading: Element): string[] {
  const wrong: string[] = [];
  const edge = heading.getBoundingClientRect();
  for (const el of heading.querySelectorAll("p, span, button")) {
    const r = el.getBoundingClientRect();
    if (r.width && (r.left < edge.left - 0.5 || r.right > edge.right + 0.5 || r.bottom > edge.bottom + 0.5))
      wrong.push(`over the edge: ${el.textContent || el.getAttribute("aria-label")}`);
  }
  const text = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
  const word = document.createRange();
  while (text.nextNode())
    for (const m of (text.currentNode.textContent ?? "").matchAll(/[^\s-]+/g)) {
      word.setStart(text.currentNode, m.index);
      word.setEnd(text.currentNode, m.index + m[0].length);
      if (word.getClientRects().length > 1) wrong.push(`in two: ${m[0]}`);
    }
  return wrong;
}

for (const [width, height] of PHONES)
  test.describe(`Learn's boards at ${width}×${height}`, () => {
    test.use({ viewport: { width, height } });

    for (const [name, section, presses, own] of LESSONS)
      test(`${name} is turned round`, async ({ page }) => {
        await open(page);
        for (const press of ["Learn", section, ...presses])
          await page.getByRole("button", { name: press, exact: true }).click();
        const board = page.getByTestId("board");
        await expect(board).toHaveAttribute("data-orientation", own);
        const size = await board.boundingBox();
        const flip = page.getByRole("button", { name: "Flip board" });
        await expect(flip).toBeInViewport({ ratio: 1 });
        const button = await flip.boundingBox();
        expect(button?.height).toBeGreaterThanOrEqual(44);
        expect(button?.width).toBeGreaterThanOrEqual(40);
        expect(await page.locator("[data-board-top] > div:first-child").evaluate(badHeading)).toEqual([]);
        await flip.click();
        await expect(board).toHaveAttribute("data-orientation", own === "white" ? "black" : "white");
        expect(await board.boundingBox()).toEqual(size); // turned, not moved
      });

    test("an opening for Black: from Black's side, and practised turned round", async ({ page }) => {
      await open(page);
      for (const press of ["Learn", "Openings"])
        await page.getByRole("button", { name: press, exact: true }).click();
      await page.getByLabel("Search openings").fill("Sicilian Defense");
      await page.getByRole("button", { name: "B20 Sicilian Defense", exact: true }).click();
      const board = page.getByTestId("board");
      await expect(board).toHaveAttribute("data-orientation", "black");
      await page.getByRole("button", { name: "Practise as Black" }).click();
      const flip = page.getByRole("button", { name: "Flip board" });
      await expect(flip).toBeInViewport({ ratio: 1 });
      await flip.click();
      await expect(board).toHaveAttribute("data-orientation", "white");
      await expect(page.locator('[aria-label="Moves"] [data-current]')).toHaveAccessibleName("e4");
      await clickMove(page, "c7", "c5");
      await expect(page.getByTestId("practice-status")).toHaveText("Line complete");
    });
  });

/** The beginning of an answer's reason can be read: on the screen, nothing over it. */
const beginning = (reason: Locator) =>
  reason.evaluate((el) => {
    const { left, top, width } = el.getBoundingClientRect();
    return [6, 40].every((y) => el.contains(document.elementFromPoint(left + width / 2, top + y)));
  });

for (const [width, height, text] of [
  [360, 640, 1],
  [360, 640, 1.3],
  [320, 568, 1],
] as const)
  test.describe(`after an answer in Learn at ${width}×${height}, text ×${text} (#173)`, () => {
    test.use({ viewport: { width, height } });

    const learn = async (page: Page, ...presses: string[]) => {
      await open(page);
      await page.addStyleTag({ content: `html { font-size: ${text * 100}%; }` });
      for (const press of ["Learn", ...presses])
        await page.getByRole("button", { name: press, exact: true }).click();
      return page.getByTestId("board").boundingBox();
    };
    const steps = (page: Page) => page.getByRole("list", { name: "Steps" }).getByRole("button");

    test("Board vision: the reason and Next are in view, and the board stays where it is", async ({
      page,
    }) => {
      const board = await learn(page, "Board vision", "Light or dark", "Start");
      // h1, at White's right hand, is light (FIDE Laws 2.1), so a1 is dark, and the colours take turns.
      const square = (await page.getByTestId("vision-prompt").textContent()) ?? "";
      const light = (square.charCodeAt(0) - 97 + Number(square[1]) - 1) % 2 === 1;
      await page.getByRole("button", { name: light ? /^Dark/ : /^Light/ }).click();
      const reason = page.getByTestId("vision-feedback");
      await expect(reason).toContainText("Wrong");
      await expect.poll(() => beginning(reason)).toBe(true);
      if (text === 1) expect(await beginning(page.getByTestId("vision-sentence"))).toBe(true); // why, too
      const next = page.getByRole("button", { name: /^Next/ });
      await expect(next).toBeInViewport({ ratio: 1 });
      expect(await page.getByTestId("board").boundingBox()).toEqual(board);

      // By keyboard or switch: after a right answer the focus stays on the answers for the next question.
      await next.click();
      const second = (await page.getByTestId("vision-prompt").textContent()) ?? "";
      const isLight = (second.charCodeAt(0) - 97 + Number(second[1]) - 1) % 2 === 1;
      const right = page.getByRole("button", { name: isLight ? /^Light/ : /^Dark/ });
      await right.press("Enter");
      await expect(page.getByTestId("vision-counter")).toHaveText("3 / 10");
      await expect(right).toBeFocused();
    });

    test("Checks and captures: the result and Next are in view, and the next position starts at the top", async ({
      page,
    }) => {
      await learn(page, "Board vision", "Checks and captures", "Start");
      await page.getByRole("button", { name: "Done: no more checks" }).click();
      // The second tap of a double tap falls on Next, which has just come there: the result stays.
      await page.getByRole("button", { name: "Done: no more captures" }).dblclick();
      const result = page.getByTestId("vision-feedback");
      await expect(result).toContainText("Not all found");
      await expect.poll(() => beginning(result)).toBe(true);
      const next = page.getByRole("button", { name: /^Next/ });
      await expect(next).toBeInViewport({ ratio: 1 });
      await next.click();
      await expect(page.getByText("Tap or drag.")).toBeInViewport({ ratio: 1 });
    });

    test("Basics: the reason of a wrong answer is in view", async ({ page }) => {
      await learn(page, "Basics", "The bishop");
      await steps(page).nth(2).click();
      // A bishop goes diagonally (FIDE Laws 3.2), so from a light square it never reaches a dark one.
      await page.locator("[data-basics-choice]").first().click();
      const reason = page.getByTestId("basics-feedback");
      await expect(reason).toContainText("Not quite");
      await expect.poll(() => beginning(reason)).toBe(true);
    });

    test("Theoretical draws: the verdict and the button are in view, for a question, a move and a practice", async ({
      page,
    }) => {
      const board = await learn(page, "Theoretical draws", "Not enough to mate");
      const verdict = page.getByTestId("draws-verdict");
      const next = page.getByRole("button", { name: "Next step" });
      await steps(page).nth(1).click();
      await page.getByRole("button", { name: /^No: it is a draw/ }).click(); // a dead position (5.2.2)
      await expect(verdict).toContainText("Right");
      await expect.poll(() => beginning(verdict)).toBe(true);
      await expect(next).toBeInViewport({ ratio: 1 });
      await steps(page).nth(5).click();
      await clickMove(page, "h7", "h6"); // the only move: …Kh8 is mated by Ng6
      await expect(verdict).toHaveAttribute("data-kind", "holds");
      await expect.poll(() => beginning(verdict)).toBe(true);
      await expect(next).toBeInViewport({ ratio: 1 });
      expect(await page.getByTestId("board").boundingBox()).toEqual(board);

      await page.getByRole("button", { name: "Back to the lessons" }).click();
      await page.getByRole("button", { name: "Rook against bishop", exact: true }).click();
      await steps(page).nth(4).click();
      // The browser tests' engine counts material only: the rook is ahead, so it calls every move losing.
      await clickMove(page, "c4", "d5");
      await expect(verdict).toHaveAttribute("data-kind", "loses");
      await expect.poll(() => beginning(verdict)).toBe(true);
      await expect(page.getByRole("button", { name: "Take back" })).toBeInViewport({ ratio: 1 });
    });
  });

test("Basics says at the top of its list what a number such as (3.3) means", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await open(page);
  await page.getByRole("button", { name: "Learn", exact: true }).click();
  await page.getByRole("button", { name: "Basics", exact: true }).click();
  const list = page.locator('[data-board-page="list"]');
  await expect(list.getByText("official FIDE Laws of Chess")).toBeInViewport({ ratio: 1 });
  await list.getByRole("button", { name: "The rook" }).click();
  // The number itself stays in the lesson.
  await expect(page.locator("[data-board-panel]")).toContainText("(3.3)");
});
