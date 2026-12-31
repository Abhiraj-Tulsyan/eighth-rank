import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures";
import { box, friend, marked, onlineGame, onTab, open, play, press, tab } from "./phone";

/**
 * What a friend does on an online board that is not on the screen is said once, with the soft chime, and
 * a tap opens that board (#172, src/android/OnlineAlerts.tsx). The computer's: e2e/onlineNews.spec.ts.
 */
const alert = (page: Page) => page.getByTestId("phone-online-alert");
const played = (page: Page, kind: string) =>
  page.evaluate((k) => window.__eighthRankE2e?.soundsPlayed().filter((s) => s.kind === k).length, kind);

/** The alert says `words`, and `chimes` were heard so far. */
async function says(page: Page, words: string | RegExp, chimes: number) {
  await expect(alert(page)).toHaveText(words);
  expect(await played(page, "chime")).toBe(chimes);
}

test("from another tab: joined, your move, a draw offer, a call, the result, a rematch", async ({ page }) => {
  await open(page, [], "./?online=none");
  await page.getByTestId("online-open").click();
  const dialog = box(page, "Play a friend online");
  await dialog.getByText("White", { exact: true }).click();
  await dialog.getByRole("button", { name: "Create game" }).click();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toHaveCount(0);
  await marked(page, false);

  await tab(page, "Learn").click();
  await friend(page, "friendJoins");
  await says(page, /^Your friend joined [0-9A-Z]{4}\.$/, 1);
  await marked(page);
  await alert(page).click();
  await onTab(page, "Play");
  await expect(page.getByTestId("online-game")).toBeVisible();
  await expect(alert(page)).toHaveCount(0);

  // Looking at the game: the board shows it, nothing else does.
  await play(page, "e2", "e4");
  await friend(page, "friendMove", "e7e5");
  await marked(page);
  await friend(page, "friendOffersDraw");
  await expect(page.getByTestId("online-draw-accept")).toBeVisible();
  // At once: a notice would go again by itself.
  expect(await alert(page).count()).toBe(0);
  expect(await played(page, "chime")).toBe(1);
  await play(page, "g1", "f3");

  await tab(page, "Puzzles").click();
  await friend(page, "friendMove", "b8c6");
  await says(page, "Your move against your friend", 2);
  await marked(page);
  await friend(page, "friendNamed", "Asha");
  await friend(page, "friendOffersDraw");
  await says(page, "Asha offers a draw", 3);
  // Seen on the board itself: it does not come back.
  await tab(page, "Play").click();
  await expect(page.getByTestId("online-draw-accept")).toBeVisible();
  expect(await alert(page).count()).toBe(0);
  await tab(page, "Puzzles").click();
  await onTab(page, "Puzzles");
  expect(await alert(page).count()).toBe(0);
  await friend(page, "friendCalls");
  await expect(alert(page)).toHaveText("Asha is calling");
  expect(await played(page, "ring")).toBe(1);
  await alert(page).click();
  await onTab(page, "Play");
  await expect(alert(page)).toHaveCount(0);
  await page.getByTestId("online-call-decline").click();
  await press(page, "Close call controls");

  await tab(page, "Games").click();
  await friend(page, "friendResigns");
  await says(page, "You won! Asha resigned · 1-0", 4);
  await marked(page, false);
  await friend(page, "friendOffersRematch");
  await says(page, "Asha wants a rematch", 5);
  await alert(page).click();
  await onTab(page, "Play");
  await expect(page.getByTestId("online-rematch-accept")).toBeVisible();
  expect(await played(page, "chime")).toBe(5);
});

test("the screen left in the middle of a game: the friend's move is said on Play too, and a tap opens it", async ({
  page,
}) => {
  await open(page, [], "./?online=none");
  await onlineGame(page);
  await play(page, "e2", "e4");
  await friend(page, "friendMove", "e7e5");
  await play(page, "g1", "f3");
  await press(page, "Game menu");
  await page.getByTestId("online-leave").click();
  await page.getByTestId("online-leave-confirm-button").click();
  await expect(page.getByText("White to move")).toBeVisible();
  await friend(page, "friendMove", "b8c6");
  await says(page, "Your move against your friend", 1);
  await alert(page).click();
  await expect(page.getByTestId("online-game")).toBeVisible();
});

test("a draw offer still open is not hidden by the friend's move", async ({ page }) => {
  await open(page, [], "./?online=none");
  await onlineGame(page);
  await play(page, "e2", "e4");
  await tab(page, "Games").click();
  await friend(page, "friendOffersDraw");
  await says(page, "Your friend offers a draw", 1);
  await friend(page, "friendMove", "e7e5");
  await marked(page);
  await expect(alert(page)).toHaveText("Your friend offers a draw");
});

test("a game found at the start: its old move is not news, the friend's next thing is", async ({ page }) => {
  // The age question was answered on another day: it holds no notice back.
  await open(page, [["play.family.v1", '{"age":"older"}']], "./?online=black");
  await marked(page);
  expect(await played(page, "chime")).toBe(0);
  expect(await alert(page).count()).toBe(0);
  await friend(page, "friendOffersDraw");
  await says(page, "Your friend offers a draw", 1);
});

test("a friend who joins and moves at once: the move is said last", async ({ page }) => {
  await open(page, [], "./?online=none");
  await page.getByTestId("online-open").click();
  const dialog = box(page, "Play a friend online");
  await dialog.getByText("Black", { exact: true }).click();
  await dialog.getByRole("button", { name: "Create game" }).click();
  await dialog.getByRole("button", { name: "Done" }).click();
  await tab(page, "Learn").click();
  await friend(page, "friendJoins");
  await says(page, /^Your friend joined/, 1);
  await friend(page, "friendMove", "e2e4");
  await says(page, "Your move against your friend", 2);
});

test("what happens while a call rings is said when the call is over", async ({ page }) => {
  await page.clock.install();
  await open(page, [], "./?online=none");
  await onlineGame(page);
  await play(page, "e2", "e4");
  await tab(page, "Learn").click();
  await friend(page, "friendCalls");
  await expect(alert(page)).toHaveText("Friend is calling");
  await friend(page, "friendResigns");
  await marked(page, false);
  await page.clock.runFor(10_000);
  await expect(alert(page)).toHaveText("Friend is calling");
  await friend(page, "friendHangsUp");
  await says(page, "You won! Your friend resigned · 1-0", 1);
  // Its own time, from now on.
  await page.clock.runFor(4_000);
  await expect(alert(page)).toHaveText("You won! Your friend resigned · 1-0");
  await page.clock.runFor(1_000);
  await expect(alert(page)).toHaveCount(0);
});

test("two boards: each thing is said once, also with one board on the screen; no chime with sounds off", async ({
  page,
}) => {
  await open(page, [["sound.enabled", "false"]], "./?online=none");
  await onlineGame(page);
  await play(page, "e2", "e4");
  await press(page, "Add board");
  const dialog = box(page, "Play a friend online");
  await dialog.getByRole("button", { name: "Create game" }).click();
  await expect(dialog.getByTestId("online-code-text")).toBeVisible();
  await friend(page, "friendJoins");
  await expect(dialog).toHaveCount(0);
  await friend(page, "select", 1);
  await friend(page, "friendMove", "e7e5");
  await says(page, "Your move on Board 1", 0);
  await friend(page, "friendOffersDraw");
  await says(page, "Your friend offers a drawBoard 1", 0);
});

test("on Play, a checkmate on the board that is not shown is heard once", async ({ page }) => {
  await open(page, [], "./?online=none");
  await onlineGame(page);
  await play(page, "f2", "f3");
  await friend(page, "friendMove", "e7e5");
  await marked(page);
  await play(page, "g2", "g4");
  await press(page, "Add board");
  const dialog = box(page, "Play a friend online");
  await dialog.getByText("Black", { exact: true }).click();
  await dialog.getByRole("button", { name: "Create game" }).click();
  await expect(dialog.getByTestId("online-code-text")).toBeVisible();
  await friend(page, "friendJoins");
  await expect(dialog).toHaveCount(0);
  await friend(page, "select", 1);
  await friend(page, "friendMove", "d8h4");
  await says(page, "Your friend won. Checkmate · 0-1Board 1", 1);
});
