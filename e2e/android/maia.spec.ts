import { expect, type Page } from "@playwright/test";
import { test } from "../fixtures";
import { clickMove, likeliestDraws } from "../helpers";

/**
 * Maia on the phone (e2e/maia.spec.ts says how the test Maia plays): the same choice of
 * opponent, its name beside the score, and what players play in one row under the moves.
 * Everything must be whole on every phone, and the board where it was.
 */
async function open(page: Page, settings: [string, string][] = [], path = "./") {
  await likeliestDraws(page);
  await page.addInitScript((list) => {
    if (!sessionStorage.getItem("eighth-rank-e2e-settings"))
      sessionStorage.setItem("eighth-rank-e2e-settings", JSON.stringify(list));
  }, settings);
  await page.goto(path);
  await page.getByRole("button", { name: "Yes", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

/** Visible text inside `selector` that is cut, on two lines, or outside the screen. */
function problems(page: Page, selector: string, oneLine: string[] = []) {
  return page.locator(selector).evaluate((box, single) => {
    const wrong: string[] = [];
    for (const el of box.querySelectorAll<HTMLElement>("p, span, strong, input, button, label")) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(el).visibility === "hidden") continue;
      const name = (el as HTMLInputElement).value || el.textContent || "";
      if (!name.trim()) continue;
      if (r.left < -0.5 || r.right > innerWidth + 0.5 || r.top < -0.5 || r.bottom > innerHeight + 0.5)
        wrong.push(`off the screen: ${name}`);
      if (el.clientWidth && el.scrollWidth > el.clientWidth + 1) wrong.push(`cut: ${name}`);
      if (single.includes(name)) {
        const range = document.createRange();
        range.selectNodeContents(el);
        if (new Set([...range.getClientRects()].map((x) => Math.round(x.bottom / 6))).size > 1)
          wrong.push(`on two lines: ${name}`);
      }
    }
    return wrong;
  }, oneLine);
}

// The owner's phone, a short one, the narrowest, and the owner's held sideways.
for (const [width, height] of [
  [360, 712],
  [360, 640],
  [320, 568],
  [712, 360],
] as const) {
  test.describe(`a phone of ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test("choosing Maia and playing it: all text whole, the name on one line beside a hint", async ({
      page,
    }) => {
      await open(page);
      await page.getByRole("button", { name: "Computer", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Play the computer" });
      await expect(dialog).toHaveCSS("opacity", "1");
      await dialog.getByText("Maia", { exact: true }).click();
      await dialog.getByText("White", { exact: true }).click();
      await expect(dialog.getByTestId("level-description")).toHaveText("1000");
      if (height > width) expect(await problems(page, '[role="dialog"]')).toEqual([]);
      await dialog.getByRole("button", { name: "Start game" }).click();
      await expect(dialog).toHaveCount(0);
      const top = page.locator('[data-board-page="play"]');
      await expect(top.getByRole("button", { name: "Hint" })).toBeVisible();
      await expect(top.getByText("1000")).toBeVisible();
      expect(await problems(page, '[data-board-page="play"]', ["Maia 1000", "1000"])).toEqual([]);
      await clickMove(page, "e2", "e4");
      // Stockfish would play a5.
      await expect(page.getByRole("button", { name: "Nh6", exact: true })).toBeVisible();
      // Stockfish judges: its score and its hint.
      await expect(page.getByTestId("play-score")).toHaveText(/\d/);
      await top.getByRole("button", { name: "Hint" }).click();
      await expect(top.getByRole("button", { name: "Show where" })).toBeEnabled();
      expect(await problems(page, '[data-board-page="play"]', ["White to move"])).toEqual([]);
      await page.getByRole("button", { name: "Resign", exact: true }).click();
      await page.getByRole("button", { name: "Confirm resignation" }).click();
      await expect(page.getByRole("alertdialog")).toContainText("Maia 1000 won");
    });

    test("its file missing: the reason is whole, once, and Stockfish never moves for it", async ({
      page,
    }) => {
      await open(page, [["play.opponent", '"maia"']], "./?maia=missing");
      await page.getByRole("button", { name: "Computer", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Play the computer" });
      await dialog.getByText("White", { exact: true }).click();
      await dialog.getByRole("button", { name: "Start game" }).click();
      await expect(dialog).toHaveCount(0);
      await clickMove(page, "e2", "e4");
      const alert = page.getByRole("alert", { name: "The computer could not move" });
      await expect(alert).toContainText("Maia's file cannot be read. Install 8th Rank again.");
      await alert.scrollIntoViewIfNeeded();
      expect(await problems(page, '[role="alert"]')).toEqual([]);
      await expect(page.getByTestId("move-strip").getByRole("button")).toHaveCount(1);
    });

    test("Analysis, its file missing: the reason fits in the row, no line of it cut", async ({ page }) => {
      await open(page, [["analysis.humanMoves", "true"]], "./?maia=missing");
      await page.getByRole("button", { name: "Analysis", exact: true }).click();
      const said = page.getByTestId("human-moves").getByText("Maia's file cannot be read.");
      await expect(said).toBeVisible();
      const [text, row] = await said.evaluate((e) => [
        e.getBoundingClientRect(),
        (e.parentElement as HTMLElement).getBoundingClientRect(),
      ]);
      expect(text.top).toBeGreaterThanOrEqual(row.top);
      expect(text.bottom).toBeLessThanOrEqual(row.bottom);
      await expect(said).toBeInViewport({ ratio: 1 });
    });

    test("Analysis: what players play fits in one row and moves nothing", async ({ page }) => {
      await open(page);
      await page.getByRole("button", { name: "Analysis", exact: true }).click();
      await page.getByRole("button", { name: "Load", exact: true }).click();
      await page.getByLabel("FEN or PGN").fill("1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7#");
      await page.getByRole("dialog").getByRole("button", { name: "Load", exact: true }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      for (let i = 0; i < 5; i++) await page.getByRole("button", { name: "Forward" }).click();
      await expect(page.getByTestId("engine-line").first()).toBeVisible();
      await expect(page.getByTestId("human-moves")).toHaveCount(0);
      const board = await page.locator("cg-board").boundingBox();

      await page.getByRole("button", { name: "Analysis settings" }).click();
      const control = page.getByRole("switch", { name: "What players play" });
      await expect(control).toBeInViewport({ ratio: 1 });
      await control.check({ force: true });
      await page.keyboard.press("Escape");
      const rows = page.getByTestId("human-move");
      await expect(rows).toHaveText(["Nge760%", "Nh625%", "Nf615%played"]);
      for (let i = 0; i < 3; i++) await expect(rows.nth(i)).toBeInViewport({ ratio: 1 });
      expect(await page.locator("cg-board").boundingBox()).toEqual(board);
      // The rating and the three moves are one row: the same top and height.
      const line = [page.getByRole("combobox", { name: "Players rated" }), ...(await rows.all())];
      const boxes = await Promise.all(line.map((el) => el.boundingBox()));
      expect(new Set(boxes.map((b) => `${Math.round(b?.y ?? 0)}, ${b?.height} high`)).size).toBe(1);
      expect(await problems(page, '[data-testid="human-moves"]')).toEqual([]);
      // The panel under the board does not have to be scrolled for it.
      expect(
        await page.locator("[data-board-panel]").evaluate((p) => p.scrollHeight - p.clientHeight),
      ).toBeLessThanOrEqual(1);
      await rows.first().click();
      await expect(page.getByRole("button", { name: "Nge7", exact: true })).toBeVisible();
    });
  });
}
