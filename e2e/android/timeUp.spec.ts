import { expect, type Page } from "@playwright/test";
import { test } from "../fixtures";

/**
 * A phone's analysis stops after 20 seconds (TIME_LIMIT_MS). The engine lines then say so in
 * short at the end of the first line, "Time's up · 6/9" (depth reached / depth chosen): the
 * lines' header that says it in full is hidden on Play and on short screens, and on a phone's
 * width it wrapped and pushed lines out of their box. The mark must be seen on every screen
 * with engine lines, keep every line in view and leave the board where it was.
 *
 * ?engine=deep&depthMs=3000: one depth every 3 s, so a phone's search of depth 9 stops at 20 s,
 * after depth 6 (18 s; depth 7 would come at 21 s).
 */

/** As if the app had been used before: these settings are stored (the e2e build keeps them in the tab). */
async function open(page: Page, settings: [string, string][] = []) {
  await page.clock.install();
  await page.addInitScript((list) => {
    if (!sessionStorage.getItem("eighth-rank-e2e-settings"))
      sessionStorage.setItem("eighth-rank-e2e-settings", JSON.stringify(list));
  }, settings);
  await page.goto("./?engine=deep&depthMs=3000");
  // The first start's question (src/android/FamilyControls.tsx).
  await page.getByRole("button", { name: "Yes", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

/**
 * What is wrong with the engine lines: a line not whole inside the lines' box, or the mark not
 * inside its line after the moves.
 */
function problems(page: Page): Promise<string[]> {
  return page.getByTestId("engine-lines").evaluate((box) => {
    type Edges = { top: number; bottom: number; left: number; right: number };
    const inside = (r: Edges, o: Edges) =>
      r.top >= o.top - 0.5 &&
      r.bottom <= o.bottom + 0.5 &&
      r.left >= o.left - 0.5 &&
      r.right <= o.right + 0.5;
    const b = box.getBoundingClientRect();
    const top = b.top + box.clientTop;
    const left = b.left + box.clientLeft;
    const area = { top, bottom: top + box.clientHeight, left, right: left + box.clientWidth };
    const wrong = [...box.querySelectorAll('[data-testid="engine-line"]')].flatMap((line, i) =>
      inside(line.getBoundingClientRect(), area) ? [] : [`line ${i + 1} is not whole in the box`],
    );
    const mark = box.querySelector('[data-testid="engine-time-up"]') as HTMLElement;
    const m = mark.getBoundingClientRect();
    if (!inside(m, (mark.closest('[data-testid="engine-line"]') as HTMLElement).getBoundingClientRect()))
      wrong.push("the mark is not inside its line");
    if ((mark.previousElementSibling as HTMLElement).getBoundingClientRect().right > m.left + 0.5)
      wrong.push("the moves run into the mark");
    return wrong;
  });
}

/** Lets the search run past its 20 s, then checks the mark, the lines and the board. */
async function timeUp(page: Page, lineCount: number) {
  const lines = page.getByTestId("engine-line");
  await expect(lines.first()).toBeVisible(); // depth 1, 3 s in
  const board = await page.locator("cg-board").boundingBox();
  await page.clock.runFor(20_000); // 23 s or later: stopped at 20 s
  const mark = page.getByTestId("engine-time-up");
  await expect(mark).toHaveText("Time's up · 6/9");
  await expect(lines.first().getByTestId("engine-time-up")).toBeVisible();
  // The long one is not shown on a phone, where it does not fit.
  await expect(page.getByTestId("engine-depth")).toBeHidden();
  await expect(lines).toHaveCount(lineCount);
  expect(await problems(page)).toEqual([]);
  expect(await page.locator("cg-board").boundingBox()).toEqual(board);

  // Stockfish's lines are long (the test engine's are two moves): such a line ends in "…"
  // before the mark, on one row. Nothing redraws the lines once the search has stopped.
  const height = (await lines.first().boundingBox())?.height;
  const cut = await mark.evaluate((el) => {
    const moves = el.previousElementSibling as HTMLElement;
    moves.textContent = "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O";
    return moves.scrollWidth > moves.clientWidth;
  });
  expect(cut).toBe(true);
  await expect(mark).toHaveText("Time's up · 6/9");
  expect((await lines.first().boundingBox())?.height).toBe(height);
  expect(await problems(page)).toEqual([]);
  expect(await page.locator("cg-board").boundingBox()).toEqual(board);
}

// 360x712 at 2x is the owner's phone; 360x640 a short one, where Analysis hides the lines' header.
for (const [width, height] of [
  [360, 640],
  [360, 712],
] as const) {
  test.describe(`a phone of ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test("Analysis: time's up is seen on the first engine line, the lines stay in their box", async ({
      page,
    }) => {
      await open(page);
      await page.getByRole("button", { name: "Analysis", exact: true }).click();
      await timeUp(page, 2); // a phone's two lines
    });

    test("Play the computer with three engine lines: time's up is seen, the board stays put", async ({
      page,
    }) => {
      await open(page, [
        ["display.engineLines", "true"],
        ["analysis.lines", "3"],
      ]);
      await page.getByRole("button", { name: "Computer", exact: true }).click();
      await page.getByText("White", { exact: true }).click();
      await page.getByRole("button", { name: "Start game" }).click();
      await timeUp(page, 3);
    });
  });
}
