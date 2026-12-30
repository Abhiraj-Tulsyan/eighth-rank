import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures";
import { clickMove } from "../helpers";
import { box, friend, onlineGame, onTab, open, play, press, tab } from "./phone";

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
