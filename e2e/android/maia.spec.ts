import { expect, type Page } from "@playwright/test";
import { test } from "../fixtures";
import { clickMove, likeliestDraws } from "../helpers";

/**
 * Maia on the phone (e2e/maia.spec.ts says how the test Maia plays): the same choice of
 * opponent, and its name beside the score. Everything must be whole on every phone.
 */
async function open(page: Page, settings: [string, string][] = [], path = "./") {
  await likeliestDraws(page);
  await page.addInitScript((list) => {
    if (!sessionStorage.getItem("eighth-rank-e2e-settings"))
      sessionStorage.setItem("eighth-rank-e2e-settings", JSON.stringify(list));
  }, settings);
  await page.goto(path);
  // As wide as a phone's Roboto. A computer's own font can be much wider (GitHub's is DejaVu Sans).
  await page.addStyleTag({
    content: ":root { --mantine-font-family: 'Liberation Sans', sans-serif !important; }",
  });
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

    test("Stockfish missing: Maia still plays, and the reason there is no hint is whole", async ({
      page,
    }) => {
      await open(page, [["play.opponent", '"maia"']], "./?engine=missing");
      await page.getByRole("button", { name: "Computer", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Play the computer" });
      await dialog.getByText("White", { exact: true }).click();
      await dialog.getByRole("button", { name: "Start game" }).click();
      await expect(dialog).toHaveCount(0);
      await clickMove(page, "e2", "e4");
      await expect(page.getByRole("button", { name: "Nh6", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Hint" }).click();
      await expect(page.getByText("No hint: Stockfish is not running.")).toBeVisible();
      expect(await problems(page, '[data-board-page="play"]')).toEqual([]);
    });
  });
}
