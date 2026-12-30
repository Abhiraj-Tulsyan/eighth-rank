import { expect, test } from "@playwright/test";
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
