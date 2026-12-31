import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures";
import { clickMove } from "../helpers";
import { box, friend, onlineGame, onTab, open, play, press, problems, tab } from "./phone";

/** Play and the other tabs: what you left is as you left it when you come back (#175). */
const result = (page: Page) => page.getByTestId("game-over");
/** A move on the board of this phone; `then` is the line under the board after it. */
async function local(page: Page, from: string, to: string, then: string | RegExp) {
  await clickMove(page, from, to);
  await expect(page.locator("main").getByText(then)).toBeVisible();
}
/** The shortest checkmate there is. */
async function mate(page: Page) {
  await local(page, "f2", "f3", "Black to move");
  await local(page, "e7", "e5", "White to move");
  await local(page, "g2", "g4", "Black to move");
  await clickMove(page, "d8", "h4");
}

test("a result window that was closed stays closed for that game, and the next result shows", async ({
  page,
}) => {
  await open(page);
  await mate(page);
  await expect(result(page)).toContainText("Checkmate");
  await tab(page, "Learn").click();
  await tab(page, "Play").click();
  // Not closed: it is still there.
  await result(page).getByRole("button", { name: "Close" }).click();
  await expect(result(page)).toHaveCount(0);
  await tab(page, "Learn").click();
  await onTab(page, "Learn");
  await tab(page, "Play").click();
  await expect(page.getByText("Checkmate — Black wins")).toBeVisible();
  expect(await result(page).count()).toBe(0);
  await press(page, "Reset board");
  await mate(page);
  await expect(result(page)).toBeVisible();
});

test("online: a closed result stays closed too, Game result shows it, and an offered rematch opens it", async ({
  page,
}) => {
  await open(page, [], "./?online=none");
  await onlineGame(page);
  await play(page, "e2", "e4");
  await friend(page, "friendResigns");
  await result(page).getByRole("button", { name: "Close" }).click();
  await tab(page, "Learn").click();
  await onTab(page, "Learn");
  await tab(page, "Play").click();
  const again = page.getByRole("button", { name: "Game result" });
  await expect(again).toBeVisible();
  expect(await result(page).count()).toBe(0);
  await again.click();
  await expect(result(page)).toBeVisible();
  await result(page).getByRole("button", { name: "Close" }).click();
  await friend(page, "friendOffersRematch");
  await expect(result(page)).toContainText("wants a rematch");
  await result(page).getByRole("button", { name: "Close" }).click();
  await tab(page, "Learn").click();
  await onTab(page, "Learn");
  await tab(page, "Play").click();
  await expect(again).toBeVisible();
  expect(await result(page).count()).toBe(0);
});

test("online: a result closed with a rematch offer stays closed when the friend leaves", async ({ page }) => {
  await open(page, [], "./?online=none");
  await onlineGame(page);
  await play(page, "e2", "e4");
  await friend(page, "friendResigns");
  // Declined: the next offer is a new one.
  await friend(page, "friendOffersRematch");
  await page.getByTestId("online-rematch-decline").click();
  await friend(page, "friendOffersRematch");
  await expect(result(page)).toContainText("wants a rematch");
  await result(page).getByRole("button", { name: "Close" }).click();
  await expect(result(page)).toHaveCount(0);
  await friend(page, "friendLeaves");
  await expect(page.getByRole("button", { name: "Voice call" })).toHaveCount(0);
  expect(await result(page).count()).toBe(0);
  await press(page, "Game result");
  await expect(result(page)).toContainText("Your friend left");
});

test("the chart button never throws your analysis away without a question", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await open(page);
  const chart = "Analyse this position";
  // A move can have its mark behind it.
  const moves = page.locator("[data-node]");
  const question = box(page, "Replace your analysis?");
  await tab(page, "Analysis").click();
  await clickMove(page, "d2", "d4");
  await expect(moves).toHaveText([/^d4/]);

  // Nothing on the board in Play: Analysis opens as you left it.
  await tab(page, "Play").click();
  await press(page, chart);
  await onTab(page, "Analysis");
  await expect(moves).toHaveText([/^d4/]);

  // Moves in Play: it asks first, and Cancel keeps both boards.
  await tab(page, "Play").click();
  await local(page, "e2", "e4", "Black to move");
  await press(page, chart);
  await expect(question).toHaveCSS("opacity", "1");
  expect(await problems(page, '[role="dialog"]')).toEqual([]);
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(question).toHaveCount(0);
  await onTab(page, "Play");
  await tab(page, "Analysis").click();
  await expect(moves).toHaveText([/^d4/]);
  await tab(page, "Play").click();
  await press(page, chart);
  await question.getByRole("button", { name: "Replace" }).click();
  await onTab(page, "Analysis");
  await expect(moves).toHaveText([/^e4/]);

  // Nothing of your own was added to that game: the next one opens at once.
  await tab(page, "Play").click();
  await press(page, "Reset board");
  await local(page, "c2", "c4", "Black to move");
  await press(page, chart);
  await onTab(page, "Analysis");
  await expect(moves).toHaveText([/^c4/]);
  // A move added to it is yours.
  await clickMove(page, "g8", "f6");
  await expect(moves).toHaveCount(2);
  await tab(page, "Play").click();
  await press(page, chart);
  await expect(question).toBeVisible();
});

test("a result card and Games ask before they take the place of your own analysis (#185)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await open(page, [], "./?online=none");
  const moves = page.locator("[data-node]");
  const question = box(page, "Replace your analysis?");
  await tab(page, "Analysis").click();
  await clickMove(page, "d2", "d4");
  await expect(moves).toHaveText([/^d4/]);
  await tab(page, "Play").click();
  await onlineGame(page);
  await play(page, "e2", "e4");
  await friend(page, "friendResigns");
  const analyse = result(page).getByRole("button", { name: "Analyse" });
  await analyse.click();
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(question).toHaveCount(0);
  await expect(analyse).toBeVisible();

  // In Games it is on top of the window it is pressed in, and Android's Back is a no.
  await tab(page, "Games").click();
  await press(page, "Online", "Saved game actions");
  const actions = box(page, "Game actions");
  await actions.getByRole("button", { name: "Analyse" }).click();
  await expect(question).toHaveCSS("opacity", "1");
  expect(await problems(page, '[role="dialog"] >> nth=-1')).toEqual([]);
  // Nothing lies over its buttons.
  await question.getByRole("button", { name: "Cancel" }).click({ trial: true });
  await page.evaluate(() => window.__eighthRankE2e?.back());
  await expect(question).toHaveCount(0);
  await expect(actions).toBeVisible();
  await page.evaluate(() => window.__eighthRankE2e?.back());
  await expect(actions).toHaveCount(0);
  await onTab(page, "Games");
  await tab(page, "Analysis").click();
  await expect(moves).toHaveText([/^d4/]);

  await tab(page, "Play").click();
  await analyse.click();
  await question.getByRole("button", { name: "Replace" }).click();
  await onTab(page, "Analysis");
  await expect(moves).toHaveText([/^e4/]);
  // Nothing of your own was added to it: the same game opens again at once.
  await tab(page, "Games").click();
  await press(page, "Online");
  await page.getByRole("button", { name: /You vs Friend/ }).click();
  await onTab(page, "Analysis");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
