import { expect, test } from "@playwright/test";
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
