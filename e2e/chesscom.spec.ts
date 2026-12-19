import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { openApp } from "./helpers";

/**
 * Chess.com games (docs/database.md, schema 7): connect an account in Settings
 * only after "Is this you?", only its latest game at first, then Sync in Games
 * brings the games finished after it. Chess.com is stood in for
 * (src/test/e2e/installMocks.ts: the player "erik" and chesscomArchive()).
 */

const games = (page: Page) => page.getByRole("table", { name: "Saved games" }).getByRole("row");

/** The moves on the Analysis page, without their marks (as analysis.spec.ts reads them). */
const moveTree = (page: Page) =>
  page.locator('[aria-label="Moves"]').evaluate((el) => {
    const words: string[] = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      if (walk.currentNode.parentElement?.closest('[data-testid="move-quality"]')) continue;
      const t = walk.currentNode.textContent?.trim();
      if (t) words.push(t);
    }
    return words.join(" ");
  });

/** Goes to a page through the app's menu (a new page load would forget the stand-in's games). */
const menu = (page: Page, item: "Games" | "Settings") =>
  page
    .getByRole("navigation", { name: item === "Games" ? "Main" : "App" })
    .getByText(item, { exact: true })
    .click();

async function connectErik(page: Page) {
  await page.getByLabel("Your Chess.com username").fill("Erik");
  await page.getByRole("button", { name: "Find" }).click();
  const card = page.getByTestId("chesscom-found");
  await expect(card.getByText("Is this you?")).toBeVisible();
  await card.getByRole("button", { name: "Yes, that's me" }).click();
  await expect(page.getByTestId("chesscom-notice")).toHaveText(
    "Connected. Your last game is in Games, under Chess.com.",
  );
}

test("connect from Games, see your latest game, Sync the later ones and analyse one", async ({ page }) => {
  await openApp(page, "/#/games");
  await page.getByRole("tab", { name: "Chess.com" }).click();
  await expect(page.getByTestId("chesscom-connect-first")).toContainText(
    "Connect your Chess.com account to get your Chess.com games.",
  );
  await page.getByRole("button", { name: "Connect in Settings" }).click();
  await expect(page.getByRole("tab", { name: "Accounts", selected: true })).toBeVisible();

  // The card says who the name belongs to before anything is saved.
  await page.getByLabel("Your Chess.com username").fill("erik");
  await page.getByRole("button", { name: "Find" }).click();
  const card = page.getByTestId("chesscom-found");
  await expect(card.getByTestId("chesscom-found-name")).toHaveText("Erik");
  await expect(card.getByTestId("chesscom-found-ratings")).toHaveText("Rapid 1492 · Blitz 1301 · Daily 1028");
  await expect(card.getByTestId("chesscom-found-latest")).toContainText(
    "Erik vs Mira · Checkmate — White wins",
  );
  // How it went for Erik (White, 1-0).
  await expect(card.getByTestId("chesscom-outcome")).toHaveText("Won");
  await card.getByRole("button", { name: "Yes, that's me" }).click();
  await expect(page.getByTestId("chesscom-connected")).toContainText("Connected as Erik");

  await page.getByRole("button", { name: "Your Chess.com games" }).click();
  await expect(page.getByRole("tab", { name: "Chess.com", selected: true })).toBeVisible();
  await expect(games(page)).toHaveCount(2); // the header and the latest game
  await expect(games(page).nth(1).getByTestId("games-chesscom-id")).toHaveText("chess.com …50000001");

  await expect(page.getByTestId("chesscom-sync-reach")).toHaveText(
    "Sync brings in the games you played in the last two months. Chess.com usually lists a game a few minutes after it ends.",
  );
  await page.getByTestId("chesscom-sync").click();
  await expect(page.getByTestId("chesscom-sync-notice")).toHaveText(
    "1 new game. 1 game was left out: a chess variant such as Chess960, an aborted game, or a game 8th Rank could not read.",
  );
  await expect(games(page)).toHaveCount(3);
  const rapid = games(page).nth(1);
  await expect(rapid.getByTestId("games-chesscom-kind")).toHaveText("Rapid 10+0");
  await expect(rapid.getByRole("cell").nth(3)).toHaveAttribute("title", "White resigned — Black wins");
  await expect(rapid.getByRole("cell").nth(3).getByText("0-1", { exact: true })).toBeVisible();
  // Erik had Black: 0-1 is a win for him.
  await expect(rapid.getByTestId("chesscom-outcome")).toHaveText("Won");
  await expect(rapid.getByTestId("games-opening")).toHaveText("Queen's Gambit Declined");
  await expect(rapid.getByRole("button", { name: /^(Open|Continue)$/ })).toHaveCount(0);

  // Nothing new since: the same games stay, once each; a note at the top right says why a game
  // just finished may be missing.
  await page.getByTestId("chesscom-sync").click();
  await expect(
    page.getByText(
      "Chess.com can take a couple of minutes to list a game you have just finished. If one is missing, Sync again in a moment.",
    ),
  ).toBeVisible();
  await expect(page.getByTestId("chesscom-sync-notice")).toHaveText("No new games.");
  await expect(games(page)).toHaveCount(3);

  await rapid.getByRole("button", { name: "Analyse the game Mira vs Erik" }).click();
  await expect(page.getByRole("heading", { name: "Analysis" })).toBeVisible();
  await expect.poll(() => moveTree(page)).toBe("1. d4 d5 2. c4 e6");

  // Games played here are their own list.
  await menu(page, "Games");
  await page.getByRole("tab", { name: "Played in 8th Rank" }).click();
  await expect(page.getByRole("tab", { name: "Played in 8th Rank", selected: true })).toBeVisible();
  await expect(page.getByTestId("games-none")).toHaveText(
    "No games yet. Games are saved automatically as you play.",
  );
});

test("a name that is not yours, or nobody's, saves nothing", async ({ page }) => {
  await openApp(page, "/#/settings#accounts");
  await page.getByLabel("Your Chess.com username").fill("nobody_here");
  await page.getByRole("button", { name: "Find" }).click();
  await expect(page.getByTestId("chesscom-error")).toHaveText(
    "No Chess.com player called nobody_here, or the account was closed.",
  );
  await page.getByLabel("Your Chess.com username").fill("erik");
  await page.getByRole("button", { name: "Find" }).click();
  await page.getByRole("button", { name: "No, change it" }).click();
  await expect(page.getByTestId("chesscom-found")).toHaveCount(0);
  await expect(page.getByLabel("Your Chess.com username")).toHaveValue("");
  // A card is only for the name looked up: editing the name takes it away.
  await page.getByLabel("Your Chess.com username").fill("erik");
  await page.getByRole("button", { name: "Find" }).click();
  await expect(page.getByTestId("chesscom-found")).toBeVisible();
  await page.getByLabel("Your Chess.com username").press("End");
  await page.getByLabel("Your Chess.com username").pressSequentially("x");
  await expect(page.getByTestId("chesscom-found")).toHaveCount(0);

  // Through the menu, not a new page load: the stand-in keeps what was saved only in this page.
  await menu(page, "Games");
  await page.getByRole("tab", { name: "Chess.com" }).click();
  await expect(page.getByTestId("chesscom-connect-first")).toBeVisible();
  await expect(page.getByRole("table", { name: "Saved games" })).toHaveCount(0);
});

for (const remove of [false, true]) {
  test(`disconnecting ${remove ? "can remove" : "keeps"} the games brought in`, async ({ page }) => {
    await openApp(page, "/#/settings#accounts");
    await connectErik(page);
    await page.getByRole("button", { name: "Disconnect" }).click();
    const dialog = page.getByRole("dialog", { name: "Disconnect Chess.com?" });
    if (remove) await dialog.getByLabel("Also remove the games brought in from Chess.com").check();
    await dialog.getByRole("button", { name: "Disconnect" }).click();
    await expect(page.getByTestId("chesscom-notice")).toHaveText(
      remove
        ? "Disconnected. 1 game from Chess.com removed."
        : "Disconnected. The games brought in from Chess.com stay in Games.",
    );
    await expect(page.getByLabel("Your Chess.com username")).toBeVisible();

    await menu(page, "Games");
    await page.getByRole("tab", { name: "Chess.com" }).click();
    await expect(page.getByTestId("chesscom-connect-first")).toBeVisible();
    await expect(page.getByTestId("games-chesscom-id")).toHaveCount(remove ? 0 : 1);
  });
}

test("a Sync Chess.com cannot answer says why and keeps what is there", async ({ page }) => {
  await openApp(page, "/?chesscom=busy#/settings#accounts");
  await connectErik(page);
  await page.getByRole("button", { name: "Your Chess.com games" }).click();
  await page.getByTestId("chesscom-sync").click();
  await expect(page.getByTestId("chesscom-sync-error")).toHaveText(
    "Chess.com games could not be synced: Chess.com is busy right now. Try again in a minute.",
  );
  await expect(games(page)).toHaveCount(2);
});

test("an account renamed on Chess.com is looked up again and goes on where its sync was", async ({
  page,
}) => {
  await openApp(page, "/#/settings#accounts");
  await connectErik(page);
  await page.getByRole("button", { name: "Your Chess.com games" }).click();
  await page.getByTestId("chesscom-sync").click();
  await expect(games(page)).toHaveCount(3);

  await menu(page, "Settings");
  await page.getByRole("tab", { name: "Accounts" }).click();
  await page.getByRole("button", { name: "Change username" }).click();
  await page.getByLabel("Your Chess.com username").fill("erik_the_red");
  await page.getByRole("button", { name: "Find" }).click();
  const card = page.getByTestId("chesscom-found");
  await expect(card.getByTestId("chesscom-found-next")).toHaveText(
    "Already connected as Erik: your games stay, and Sync goes on from where it was.",
  );
  await card.getByRole("button", { name: "Yes, that's me" }).click();
  await expect(page.getByTestId("chesscom-notice")).toHaveText(
    "Your Chess.com account is now called Erik_The_Red. Your games stay, and Sync goes on from where it was.",
  );
  await expect(page.getByTestId("chesscom-connected")).toContainText("Connected as Erik_The_Red");

  // Nothing new, nothing twice.
  await page.getByRole("button", { name: "Your Chess.com games" }).click();
  await page.getByTestId("chesscom-sync").click();
  await expect(page.getByTestId("chesscom-sync-notice")).toHaveText("No new games.");
  await expect(games(page)).toHaveCount(3);
});
