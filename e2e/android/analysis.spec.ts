import { expect, type Page, test } from "@playwright/test";
import { clickMove } from "../helpers";
import { open, PHONES, problems } from "./phone";

for (const [width, height] of PHONES)
  test(`Analysis on a phone of ${width} by ${height}: New board asks before moves are lost`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await open(page);
    await page.getByRole("button", { name: "Analysis", exact: true }).click();
    const again = page.getByRole("button", { name: "New board" });
    const moves = page.locator("[data-node]");
    const question = page.getByRole("dialog", { name: "Start a new board?" });
    await clickMove(page, "e2", "e4");
    await expect(moves).toHaveCount(1);
    await again.click();
    await expect(question).toHaveCSS("opacity", "1");
    expect(await problems(page, '[role="dialog"]')).toEqual([]);
    await question.getByRole("button", { name: "Cancel" }).click();
    await expect(question).toHaveCount(0);
    await expect(moves).toHaveCount(1);
    await again.click();
    await question.getByRole("button", { name: "New board" }).click();
    await expect(moves).toHaveCount(0);
    // Nothing to lose now: no question.
    await again.click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

// The longest reasons the coach gives take three lines on a phone (counted on 1,300 moves of real games).
const LONG =
  "For Black: Nc3 was better: it brings your knight into the game. You were a little better, and now you are a little worse.";
for (const [width, height] of PHONES)
  test(`Analysis on a phone of ${width} by ${height}: the coach's longest reason is in view`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await open(page, [["analysis.lines", "3"]]);
    await page.getByRole("button", { name: "Analysis", exact: true }).click();
    await page.getByRole("button", { name: "Load", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("FEN or PGN").fill("r5k1/8/8/8/3Q4/8/8/7K w - - 0 1");
    await dialog.getByRole("button", { name: "Load" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("eval-bar")).toHaveAttribute("aria-valuetext", "+4.0");
    await clickMove(page, "d4", "a7");
    const coach = page.getByTestId("coach");
    await expect(coach).toContainText("Your queen on a7 can be taken for free.");
    await coach.evaluate((el, text) => {
      el.textContent = text;
    }, LONG);
    // The text itself (its box may lose a little of its padding), and all three engine lines, uncovered.
    const covered = await page.evaluate(() => {
      const out: string[] = [];
      for (const el of document.querySelectorAll('[data-testid="coach"], [data-testid="engine-line"]')) {
        const range = document.createRange();
        range.selectNodeContents(el);
        for (const r of range.getClientRects()) {
          const hit = document.elementFromPoint(r.left + 2, r.bottom - 1);
          if (!el.contains(hit)) out.push(`${el.textContent} at ${r.bottom}`);
        }
      }
      return out;
    });
    expect(covered).toEqual([]);
    await expect(page.getByTestId("engine-line")).toHaveCount(3);
  });

/** The browser has drawn the page at its new size. */
const twoFrames = (page: Page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

// The Closed Ruy Lopez, ten moves each: longer than the line of moves on any phone.
const RUY_LOPEZ =
  "e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5a4 g8f6 e1g1 f8e7 f1e1 b7b5 a4b3 d7d6 c2c3 e8g8 h2h3 c6b8 d2d4 b8d7";

test("the move on the board stays in the line of moves when the marks come (#174)", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await open(page);
  await page.getByRole("button", { name: "Friend", exact: true }).click();
  await page.getByRole("button", { name: "Start game" }).click();
  const played = page.getByTestId("move-strip").getByRole("button");
  for (const [i, move] of RUY_LOPEZ.split(" ").entries()) {
    await clickMove(page, move.slice(0, 2), move.slice(2));
    await expect(played).toHaveCount(i + 1);
  }
  await page.getByRole("button", { name: "Analyse this position" }).click();
  const shown = page.locator("[data-node][data-current]");
  await expect(shown).toHaveText(/^Nbd7/);
  await expect(shown).toBeInViewport({ ratio: 1 });
  // Every move is marked, each a little wider than before.
  await expect(page.getByTestId("move-quality")).toHaveCount(20);
  await expect(shown).toBeInViewport({ ratio: 1 });
  // The phone is turned: the line gets shorter.
  for (const [width, height] of [
    [712, 360],
    [360, 640],
    // Upright the line was longer and the browser moved it by itself: no hand did.
    [712, 360],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(shown).toBeInViewport({ ratio: 1 });
  }
  // Scrolled back to the first moves by hand: turning leaves it there.
  const first = page.locator("[data-node]").first();
  await first.evaluate((el) => el.closest("section")?.parentElement?.scrollTo(0, 0));
  await page.setViewportSize({ width: 360, height: 640 });
  await twoFrames(page);
  await expect(first).toBeInViewport({ ratio: 1 });
  await expect(shown).not.toBeInViewport();
});

test("a short line of moves too: whole on an upright phone, not when it is held sideways", async ({
  page,
}) => {
  await page.setViewportSize({ width: 712, height: 360 });
  await open(page);
  await page.getByRole("button", { name: "Analysis", exact: true }).click();
  for (const [i, move] of RUY_LOPEZ.split(" ").slice(0, 6).entries()) {
    await clickMove(page, move.slice(0, 2), move.slice(2));
    await expect(page.locator("[data-node]")).toHaveCount(i + 1);
    await expect(page.getByTestId("move-quality")).toHaveCount(i + 1);
  }
  const shown = page.locator("[data-node][data-current]");
  for (const [width, height] of [
    [712, 360],
    [360, 712],
    [712, 360],
    [360, 712],
    [712, 360],
  ] as const) {
    await page.setViewportSize({ width, height });
    await twoFrames(page);
    await expect(shown).toBeInViewport({ ratio: 1 });
  }
});
