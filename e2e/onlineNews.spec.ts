import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { clickMove, openApp } from "./helpers";

/**
 * What a friend does on an online board while another page is open is said once, with the soft chime, and
 * a click opens the board (#172, src/features/online/OnlineNews.tsx). The phone's: e2e/android/onlineAlerts.spec.ts.
 */
const friend = (page: Page, hook: string, ...args: unknown[]) =>
  page.evaluate(
    ([name, list]) => {
      const hooks = window.__eighthRankE2e?.online as unknown as Record<string, (...a: unknown[]) => void>;
      hooks[name as string]?.(...(list as unknown[]));
    },
    [hook, args] as const,
  );
/** Ask for a list, `[words]`: a notice that has just been replaced is still on the page while it goes. */
const notices = (page: Page) => page.locator(".mantine-Notification-root");
const played = (page: Page, kind: string) =>
  page.evaluate((k) => window.__eighthRankE2e?.soundsPlayed().filter((s) => s.kind === k).length, kind);
const goTo = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Main" }).getByRole("link", { name }).click();

/** Your move, recorded before the friend answers it (the board tells the app a moment after the click). */
async function play(page: Page, from: string, to: string) {
  await clickMove(page, from, to);
  await expect(page.getByTestId("nav-online-your-move")).toHaveCount(0);
}

/** One notice is shown: it says `words`, and `chimes` were heard so far. */
async function says(page: Page, words: string | RegExp, chimes: number) {
  await expect(notices(page)).toHaveText([words]);
  expect(await played(page, "chime")).toBe(chimes);
}

test("from another page: joined, your move, a draw offer, a call, the result, a rematch", async ({
  page,
}) => {
  await openApp(page);
  await goTo(page, "Online");
  await page.getByTestId("online-open").click();
  const dialog = page.getByRole("dialog", { name: /^Play a friend online/ });
  await dialog.getByText("White", { exact: true }).click();
  await dialog.getByRole("button", { name: "Create game" }).click();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();

  await goTo(page, "Games");
  await friend(page, "friendJoins");
  await says(page, /^Your friend joined [0-9A-Z]{4}\.$/, 1);
  await notices(page)
    .getByRole("button", { name: /joined/ })
    .click();
  await expect(page.getByTestId("online-game")).toBeVisible();
  await expect(notices(page)).toHaveCount(0);

  // Looking at the game: the board shows it, nothing else does.
  await play(page, "e2", "e4");
  await friend(page, "friendMove", "e7e5");
  await expect(page.getByTestId("game-status")).toContainText("Your move");
  await friend(page, "friendOffersDraw");
  await expect(page.getByTestId("online-draw-accept")).toBeVisible();
  // At once: a notice would go again by itself.
  expect(await notices(page).count()).toBe(0);
  expect(await played(page, "chime")).toBe(1);
  await play(page, "g1", "f3");

  await goTo(page, "Analysis");
  await friend(page, "friendMove", "b8c6");
  await says(page, "Your move against your friend", 2);
  await friend(page, "friendNamed", "Asha");
  await friend(page, "friendOffersDraw");
  await says(page, "Asha offers a draw", 3);
  // Seen on the board itself.
  await goTo(page, "Online");
  await expect(page.getByTestId("online-draw-accept")).toBeVisible();
  await expect(notices(page)).toHaveCount(0, { timeout: 2_000 });
  await goTo(page, "Analysis");
  await friend(page, "friendCalls");
  await expect(notices(page)).toHaveText(["Asha is calling"]);
  expect(await played(page, "ring")).toBe(1);
  await notices(page).getByRole("button", { name: "Asha is calling" }).click();
  await expect(notices(page)).toHaveCount(0);
  await page.getByTestId("online-call-decline").click();

  await goTo(page, "Games");
  await friend(page, "friendResigns");
  await says(page, "You won! Asha resigned · 1-0", 4);
  await friend(page, "friendOffersRematch");
  await says(page, "Asha wants a rematch", 5);
  await notices(page).getByRole("button", { name: "Asha wants a rematch" }).click();
  await expect(page.getByTestId("online-rematch-accept")).toBeVisible();
  expect(await played(page, "chime")).toBe(5);
});

/** An online game in progress, White, after 1. e4, and another page open. */
async function awayFromGame(page: Page) {
  await openApp(page);
  await goTo(page, "Online");
  await page.getByTestId("online-open").click();
  const dialog = page.getByRole("dialog", { name: /^Play a friend online/ });
  await dialog.getByText("White", { exact: true }).click();
  await dialog.getByRole("button", { name: "Create game" }).click();
  await expect(dialog.getByTestId("online-code-text")).toBeVisible();
  await friend(page, "friendJoins");
  await play(page, "e2", "e4");
  await goTo(page, "Games");
}

test("a game found at the start: its old move is not news, the friend's next thing is", async ({ page }) => {
  await openApp(page, "/?online=black");
  await expect(page.getByTestId("nav-online-your-move")).toHaveCount(1);
  expect(await played(page, "chime")).toBe(0);
  expect(await notices(page).count()).toBe(0);
  await friend(page, "friendOffersDraw");
  await says(page, "Your friend offers a draw", 1);
});

test("the notice of an offer goes with the offer: the friend left", async ({ page }) => {
  await page.clock.install();
  await awayFromGame(page);
  await friend(page, "friendResigns");
  await friend(page, "friendOffersRematch");
  await expect(notices(page)).toHaveText(["Your friend wants a rematch"]);
  await friend(page, "friendLeaves");
  // Long before its four seconds are over.
  await page.clock.runFor(500);
  await expect(notices(page)).toHaveCount(0, { timeout: 2_000 });
});

test("a call that ends before you answer takes its notice with it", async ({ page }) => {
  await awayFromGame(page);
  await friend(page, "friendCalls");
  await expect(notices(page)).toHaveText(["Friend is calling"]);
  await friend(page, "friendHangsUp");
  await expect(notices(page)).toHaveCount(0);
});

test("a second notice has its own four seconds", async ({ page }) => {
  await page.clock.install();
  await awayFromGame(page);
  await friend(page, "friendMove", "e7e5");
  await expect(notices(page)).toHaveText(["Your move against your friend"]);
  await page.clock.runFor(3_000);
  await friend(page, "friendResigns");
  await expect(notices(page)).toHaveText([/^You won!/]);
  // The first one's time is over now, not the second one's.
  await page.clock.runFor(3_000);
  await expect(notices(page)).toHaveText([/^You won!/]);
  await page.clock.runFor(2_000);
  await expect(notices(page)).toHaveCount(0);
});

test("a draw offer still open is not hidden by the friend's move", async ({ page }) => {
  await awayFromGame(page);
  await friend(page, "friendOffersDraw");
  await expect(notices(page)).toHaveText(["Your friend offers a draw"]);
  await friend(page, "friendMove", "e7e5");
  await expect(page.getByTestId("nav-online-your-move")).toHaveCount(1);
  await expect(notices(page)).toHaveText(["Your friend offers a draw"]);
});

test("with the boards on the screen a friend who joins another one is told, without a sound", async ({
  page,
}) => {
  await openApp(page);
  await goTo(page, "Online");
  const dialog = page.getByRole("dialog", { name: /^Play a friend online/ });
  const create = async () => {
    await dialog.getByRole("button", { name: "Create game" }).click();
    await expect(dialog.getByTestId("online-code-text")).toBeVisible();
  };
  await page.getByTestId("online-open").click();
  await create();
  await friend(page, "friendJoins");
  await page.getByTestId("online-new-board").click();
  await create();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();
  await friend(page, "friendJoins");
  await says(page, /^Your friend joined [0-9A-Z]{4}\.$/, 0);
});
