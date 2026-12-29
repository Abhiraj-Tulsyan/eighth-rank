import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { answerNameQuestion, clickMove, expectMoves, openApp, playMoves } from "./helpers";

/**
 * Settings → Updates and the start-up update check, with the updater
 * mocked (src/test/e2e/installMocks.ts, `?update=…`; the app is 0.1.0 there).
 * Links open nothing: the test reads the addresses the app asked for.
 */

type Hooks = {
  openedUrls(): string[];
  updateChecks(): number;
  restarts(): number;
  prepares(): number;
  quits(): number;
  holdInstall(): void;
  releaseInstall(): void;
  releaseUpdateCheck(): void;
};

/** The browser build's test hooks for updates and links. */
const e2e = (page: Page) => {
  const call = <K extends keyof Hooks>(name: K) =>
    page.evaluate(
      (n) => (window as unknown as { __eighthRankE2e: Record<string, () => unknown> }).__eighthRankE2e[n]?.(),
      name,
    ) as Promise<ReturnType<Hooks[K]>>;
  return {
    openedUrls: () => call("openedUrls"),
    updateChecks: () => call("updateChecks"),
    restarts: () => call("restarts"),
    prepares: () => call("prepares"),
    quits: () => call("quits"),
    holdInstall: () => call("holdInstall"),
    releaseInstall: () => call("releaseInstall"),
    releaseUpdateCheck: () => call("releaseUpdateCheck"),
  };
};

/** The dialog a newer version found at start-up opens (the mocks offer 0.3.1). */
const updateDialog = (page: Page) => page.getByRole("dialog", { name: "8th Rank 0.3.1 is available" });

/** The start-up dialog, answered "Later". */
async function later(page: Page) {
  await updateDialog(page).getByRole("button", { name: "Later" }).click();
  await expect(updateDialog(page)).toHaveCount(0);
}

/** Settings → Updates (and About for the Support link). */
async function openSettings(page: Page, tab = "Updates") {
  await page.getByRole("navigation", { name: "App" }).getByText("Settings").click();
  await page.getByRole("tab", { name: tab }).click();
  await expect(page.getByRole("tab", { name: tab })).toHaveAttribute("aria-selected", "true");
}

/** A game against the computer that Stockfish wins with its first move. */
const loseAtOnce = (page: Page) =>
  page.evaluate(() =>
    window.__eighthRankE2e?.startComputerGameFrom("k7/8/8/8/8/8/r5PP/7K b - - 0 1", "white"),
  );

test.describe("about 8th Rank", () => {
  test("the version, and links that open the Releases and Support pages in the browser", async ({ page }) => {
    await openApp(page);
    await openSettings(page);
    await expect(page.getByTestId("settings-version")).toHaveText("Version 0.1.0");
    await expect(page.getByRole("button", { name: "Copy link" })).toHaveCount(0);
    await page.getByRole("link", { name: "Releases page" }).click();
    await page.getByRole("tab", { name: "About" }).click();
    await page.getByRole("link", { name: "Buy me a coffee" }).click();
    expect(await e2e(page).openedUrls()).toEqual([
      "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases",
      "https://buymeacoffee.com/abhiraj_tulsyan",
    ]);
    // The window itself stayed on the app, on the About tab.
    await expect(page.getByTestId("about-version")).toContainText("0.1.0");
  });

  test("Check for updates when this is the newest version", async ({ page }) => {
    await openApp(page);
    await openSettings(page);
    await page.getByRole("button", { name: "Check for updates" }).click();
    await expect(page.getByTestId("update-status")).toHaveText("You have the newest version.");
    // Once at start-up, once by hand.
    expect(await e2e(page).updateChecks()).toBe(2);
  });

  test("offline: said calmly", async ({ page }) => {
    await openApp(page, "/?update=offline");
    await openSettings(page);
    await page.getByRole("button", { name: "Check for updates" }).click();
    await expect(page.getByTestId("update-status")).toContainText(
      "Could not get the update information from GitHub just now",
    );
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  test("a check that fails says why", async ({ page }) => {
    await openApp(page, "/?update=error");
    await openSettings(page);
    await page.getByRole("button", { name: "Check for updates" }).click();
    await expect(page.getByTestId("update-status")).toContainText(
      "The check did not work: update error: a newer version is published, but not for this kind of computer",
    );
  });

  test("a newer version: notes, download and install with progress, then restart", async ({ page }) => {
    await openApp(page, "/?update=available");
    await later(page);
    await openSettings(page);
    const offer = page.getByTestId("update-available");
    await expect(offer).toContainText("Version 0.3.1 is available");
    const notes = page.getByTestId("update-notes");
    await expect(notes.getByText("Added", { exact: true })).toBeVisible();
    await expect(notes.getByText("• In-app updates.")).toBeVisible();
    await expect(notes.getByText("• Clickable links in Settings.")).toBeVisible();

    await e2e(page).holdInstall();
    await page.getByRole("button", { name: "Download and install" }).click();
    await expect(page.getByTestId("update-installing")).toContainText("Downloading version 0.3.1… 40%");
    await expect(page.getByRole("progressbar", { name: "Update progress" })).toHaveAttribute(
      "aria-valuenow",
      "40",
    );
    await e2e(page).releaseInstall();

    await expect(page.getByText("Version 0.3.1 is installed")).toBeVisible();
    await expect(page.getByTestId("update-backup")).toContainText(
      "/backups/pre-update-0.1.0-to-0.3.1-20261220-100000-000.db",
    );
    await page.getByRole("link", { name: "version 0.1.0" }).click();
    await page.getByRole("button", { name: "Restart now" }).click();
    expect(await e2e(page).restarts()).toBe(1);
    expect(await e2e(page).openedUrls()).toEqual([
      "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.1.0",
    ]);
  });

  test("a game that is not saved keeps it waiting, until Retry save", async ({ page }) => {
    await openApp(page, "/?update=available&save=fail-first-result");
    await later(page);
    await loseAtOnce(page);
    await page.getByRole("alertdialog").getByRole("button", { name: "Close" }).click();
    await openSettings(page);
    const waits = page.getByTestId("update-waits-for-save");
    await expect(waits).toContainText("A game is not saved yet, and an update closes 8th Rank.");
    const install = page.getByRole("button", { name: "Download and install" });
    await expect(install).toBeDisabled();
    await waits.getByRole("button", { name: "Retry save" }).click();
    await expect(waits).toHaveCount(0);
    await install.click();
    await expect(page.getByText("Version 0.3.1 is installed")).toBeVisible();
  });

  test("on Windows it does not close a game that is played on while it downloads", async ({ page }) => {
    await openApp(page, "/?update=windows");
    await later(page);
    await page.evaluate(() =>
      window.__eighthRankE2e?.startComputerGameFrom("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1", "white"),
    );
    await openSettings(page);
    await e2e(page).holdInstall();
    const install = page.getByRole("button", { name: "Download and install" });
    await install.click();
    await expect(page.getByTestId("update-installing")).toContainText("40%");
    await page.getByRole("navigation", { name: "Main" }).getByText("Play").click();
    await playMoves(page, [["e2", "e4"]]);
    await e2e(page).releaseInstall();
    await page.getByTestId("update-notice").click();
    await expect(page.getByTestId("update-played-on")).toHaveText(
      "The update was not installed: it closes 8th Rank, and you were playing. Press the button when you want to stop. Your game is saved, and you can go on with it after the update.",
    );
    await install.click();
    await expect(page.getByText("Version 0.3.1 is installed")).toBeVisible();
  });

  test("nothing is installed when the backup fails, until the person chooses to", async ({ page }) => {
    await openApp(page, "/?update=backup-fails");
    await later(page);
    await openSettings(page);
    await page.getByRole("button", { name: "Download and install" }).click();
    const warning = page.getByTestId("update-backup-failed");
    await expect(warning).toContainText("Your data could not be backed up");
    await expect(page.getByTestId("update-failure")).toContainText("so nothing has been installed yet.");
    await expect(warning).toContainText("disk full");
    await expect(page.getByText("Version 0.3.1 is installed")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    expect(await e2e(page).restarts()).toBe(0);

    await page.getByRole("button", { name: "Install without a backup" }).click();
    await expect(page.getByText("Version 0.3.1 is installed")).toBeVisible();
    await expect(page.getByTestId("update-backup")).toContainText(
      "No backup was made before this update (you chose to install without one).",
    );
  });

  test("a download that does not match its signature installs nothing", async ({ page }) => {
    await openApp(page, "/?update=bad-signature");
    await later(page);
    await openSettings(page);
    await page.getByRole("button", { name: "Download and install" }).click();
    await expect(page.getByTestId("update-failure")).toContainText("Nothing was changed.");
    await expect(page.getByTestId("update-failure")).toContainText("signature verification failed");
  });

  test("a .deb install is sent to the release page", async ({ page }) => {
    await openApp(page, "/?update=manual");
    await later(page);
    await openSettings(page);
    await expect(page.getByTestId("update-manual")).toContainText("installed from its .deb package");
    await expect(page.getByRole("button", { name: "Download and install" })).toHaveCount(0);
    await page.getByRole("link", { name: "Open the page of version 0.3.1" }).click();
    expect(await e2e(page).openedUrls()).toEqual([
      "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.3.1",
    ]);
  });
});

test.describe("the start-up update check", () => {
  test("a newer version: a small notice in the status bar opens Settings → Updates", async ({ page }) => {
    await openApp(page, "/?update=available");
    const notice = page.getByTestId("update-notice");
    await expect(notice).toHaveText("Version 0.3.1 is available");
    expect(await e2e(page).updateChecks()).toBe(1);
    await later(page);
    await notice.click();
    await expect(page).toHaveURL(/\/settings#updates$/);
    await expect(page.getByTestId("update-available")).toBeInViewport();
    await expect(notice).toHaveCount(0);
  });

  test("silent when this is the newest version or GitHub cannot be reached", async ({ page }) => {
    for (const mode of ["none", "offline"]) {
      await openApp(page, `/?update=${mode}`);
      await expect.poll(() => e2e(page).updateChecks()).toBe(1);
      await expect(page.getByTestId("update-notice")).toHaveCount(0);
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }
  });

  test("no request when the computer is offline", async ({ page }) => {
    // The browser says it is offline (the test server itself stays reachable).
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "onLine", { configurable: true, get: () => false });
    });
    await openApp(page, "/?update=available");
    await page.waitForTimeout(300); // the check would have run by now
    expect(await e2e(page).updateChecks()).toBe(0);
    await expect(page.getByTestId("update-notice")).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("can be switched off in Settings (on by default)", async ({ page }) => {
    await openApp(page);
    await openSettings(page);
    const toggle = page.getByRole("switch", { name: /^Check for updates when 8th Rank starts/ });
    await expect(toggle).toBeChecked();
    await expect(page.locator("#updates")).toContainText("nothing about you or your games is sent");
    await toggle.click({ force: true });
    await expect(toggle).not.toBeChecked();
  });
});

// Black's king is shut in by its own pawns: Ra8 is mate.
const BACK_RANK_MATE_IN_ONE = "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1";

test.describe("the start-up update dialog", () => {
  test("a newer version: what is new, Later closes it and the notice stays; not again for that version", async ({
    page,
  }) => {
    await openApp(page, "/?update=available");
    const dialog = updateDialog(page);
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("You have version 0.1.0.");
    const notes = dialog.getByTestId("update-dialog-notes");
    await expect(notes.getByText("Added", { exact: true })).toBeVisible();
    await expect(notes.getByText("• In-app updates.")).toBeVisible();
    await expect(notes.getByText("• Clickable links in Settings.")).toBeVisible();
    await expect(dialog.getByTestId("update-dialog-critical")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Update now" })).toBeVisible();

    await later(page);
    await expect(page.getByTestId("update-notice")).toHaveText("Version 0.3.1 is available");
    expect(await e2e(page).updateChecks()).toBe(1);

    // The next start (settings are kept): the notice, no dialog for the version answered Later.
    await expect
      .poll(() => page.evaluate(() => sessionStorage.getItem("eighth-rank-e2e-settings")))
      .toContain('["updates.laterVersion","\\"0.3.1\\""]');
    await page.reload();
    await expect(page.getByTestId("update-notice")).toHaveText("Version 0.3.1 is available");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("Update now: downloaded, checked, backed up and installed with progress, then the restart offer", async ({
    page,
  }) => {
    await openApp(page, "/?update=available");
    await e2e(page).holdInstall();
    await updateDialog(page).getByRole("button", { name: "Update now" }).click();
    await expect(updateDialog(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/settings#updates$/);
    await expect(page.getByTestId("update-installing")).toContainText("Downloading version 0.3.1… 40%");
    await e2e(page).releaseInstall();

    await expect(page.getByText("Version 0.3.1 is installed")).toBeVisible();
    await expect(page.getByTestId("update-backup")).toContainText(
      "/backups/pre-update-0.1.0-to-0.3.1-20261220-100000-000.db",
    );
    await page.getByRole("button", { name: "Restart now" }).click();
    expect(await e2e(page).restarts()).toBe(1);
  });

  test("a critical update says so, and comes back at every start even after Later", async ({ page }) => {
    await openApp(page, "/?update=critical");
    for (const start of [1, 2]) {
      const dialog = updateDialog(page);
      await expect(dialog, `start ${start}`).toBeVisible();
      await expect(dialog.getByTestId("update-dialog-critical")).toHaveText(
        "Important update: it fixes a serious problem. Please update.",
      );
      const notes = dialog.getByTestId("update-dialog-notes");
      await expect(notes.getByText("Critical", { exact: true })).toBeVisible();
      await expect(
        notes.getByText("• Fixes a problem that could lose the games of the last day."),
      ).toBeVisible();
      // Later is still possible: the app is never blocked.
      await later(page);
      await expect(page.getByTestId("update-notice")).toBeVisible();
      await expect(page.getByTestId("game-status")).toHaveText("White to move");
      if (start === 1) await page.reload();
    }
  });

  test("a .deb install: the reason and the release page instead of Update now", async ({ page }) => {
    await openApp(page, "/?update=manual");
    const dialog = updateDialog(page);
    await expect(dialog.getByTestId("update-dialog-manual")).toContainText("installed from its .deb package");
    await expect(dialog.getByRole("button", { name: "Update now" })).toHaveCount(0);
    await dialog.getByRole("link", { name: "Open the page of version 0.3.1" }).click();
    expect(await e2e(page).openedUrls()).toEqual([
      "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.3.1",
    ]);
  });

  test("never during a game against the computer: it comes once the game and its review are over", async ({
    page,
  }) => {
    // The start-up check answers only once the game has begun.
    await openApp(page, "/?update=available&updateCheck=held");
    await page.evaluate(
      (fen) => window.__eighthRankE2e?.startComputerGameFrom(fen, "white"),
      BACK_RANK_MATE_IN_ONE,
    );
    await expect(page.getByTestId("game-status")).toContainText("Your move");
    await e2e(page).releaseUpdateCheck();
    // The check has answered (the notice), and the game goes on undisturbed.
    await expect(page.getByTestId("update-notice")).toHaveText("Version 0.3.1 is available");
    await expect(updateDialog(page)).toHaveCount(0);

    await playMoves(page, [["a1", "a8"]]);
    await expectMoves(page, ["Ra8#"]);
    // The game's review opens by itself; the update waits for it.
    const review = page.getByRole("dialog", { name: "Review of your game" });
    await expect(review.getByTestId("game-review")).toHaveAttribute("data-phase", "ready");
    await expect(updateDialog(page)).toHaveCount(0);
    await review.getByRole("button", { name: "Close" }).click();
    await expect(review).toHaveCount(0);
    await expect(updateDialog(page)).toBeVisible();
  });

  test("at the first start, after the name question and the voice download offer", async ({ page }) => {
    await openApp(page, "/?firstrun=1&update=available&updateCheck=held");
    await expect(page.getByTestId("name-ask")).toBeVisible();
    await e2e(page).releaseUpdateCheck();
    await expect(page.getByTestId("update-notice")).toHaveText("Version 0.3.1 is available");
    await expect(updateDialog(page)).toHaveCount(0);
    await answerNameQuestion(page);
    const offer = page.getByTestId("voice-offer");
    await expect(offer).toBeVisible();
    await expect(updateDialog(page)).toHaveCount(0);
    await offer.getByRole("button", { name: "Not now" }).click();
    await expect(offer).toHaveCount(0);
    await expect(updateDialog(page)).toBeVisible();
  });
});

test.describe("a required update", () => {
  /** The window a required update, confirmed genuine, puts over everything. */
  const required = (page: Page) => page.getByRole("dialog", { name: "Update required" });
  /** Whether the keyboard's focus is inside the required-update window. */
  const focusInside = (page: Page) =>
    required(page).evaluate((dialog) => dialog.contains(document.activeElement));

  test("confirmed, it is the whole window: no Later, no ×; Escape and clicks do nothing; the keyboard stays inside", async ({
    page,
  }) => {
    await page.goto("/?update=required");
    const dialog = required(page);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("required-update-reason")).toHaveText(
      "This version of 8th Rank has a problem that is fixed in 0.3.1. It must be updated before you can go on.",
    );
    const notes = dialog.getByTestId("required-update-notes");
    await expect(notes.getByText("Required", { exact: true })).toBeVisible();
    await expect(notes.getByText("• Fixes a way to cheat in online games.")).toBeVisible();
    await expect(dialog.getByRole("button")).toHaveText(["Quit", "Update now"]);
    expect(await e2e(page).prepares()).toBe(1);
    // Nothing of the app underneath: no menu, no board, no status bar.
    await expect(page.getByRole("navigation")).toHaveCount(0);
    await expect(page.getByTestId("board")).toHaveCount(0);
    await expect(page.getByTestId("update-notice")).toHaveCount(0);
    // It fills the window.
    const box = await dialog.boundingBox();
    const viewport = page.viewportSize();
    expect(box?.width).toBe(viewport?.width);
    expect(box?.height).toBe(viewport?.height);

    await page.keyboard.press("Escape");
    await page.mouse.click(3, 3);
    await page.mouse.click((viewport?.width ?? 800) - 3, (viewport?.height ?? 600) - 3);
    await expect(dialog).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(1);

    await dialog.getByRole("button", { name: "Update now" }).focus();
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab");
      expect(await focusInside(page), `Tab ${i + 1}`).toBe(true);
    }
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Shift+Tab");
      expect(await focusInside(page), `Shift+Tab ${i + 1}`).toBe(true);
    }
    // A reload is a new start: it is confirmed again and blocks again.
    await page.reload();
    await expect(required(page)).toBeVisible();
    expect(await e2e(page).quits()).toBe(0);
  });

  test("Update now installs inside it, with progress, then Restart now", async ({ page }) => {
    await page.goto("/?update=required");
    const dialog = required(page);
    await expect(dialog).toBeVisible();
    await e2e(page).holdInstall();
    await dialog.getByRole("button", { name: "Update now" }).click();
    await expect(dialog.getByTestId("update-installing")).toContainText("Downloading version 0.3.1… 40%");
    await expect(dialog.getByRole("button")).toHaveCount(0);
    await e2e(page).releaseInstall();
    await expect(dialog.getByText("Version 0.3.1 is installed")).toBeVisible();
    await expect(dialog.getByTestId("update-backup")).toContainText(
      "/backups/pre-update-0.1.0-to-0.3.1-20261220-100000-000.db",
    );
    await dialog.getByRole("button", { name: "Restart now" }).click();
    expect(await e2e(page).restarts()).toBe(1);
    await expect(page.getByRole("navigation")).toHaveCount(0);
  });

  test("a game that is not saved keeps it waiting, until Retry save", async ({ page }) => {
    await openApp(page, "/?update=required&updateCheck=held&save=fail-first-result");
    await loseAtOnce(page);
    await e2e(page).releaseUpdateCheck();
    const dialog = required(page);
    const waits = dialog.getByTestId("update-waits-for-save");
    await expect(waits).toContainText("A game is not saved yet, and an update closes 8th Rank.");
    await expect(dialog.getByRole("button", { name: "Update now" })).toBeDisabled();
    await waits.getByRole("button", { name: "Retry save" }).click();
    await expect(waits).toHaveCount(0);
    await dialog.getByRole("button", { name: "Update now" }).click();
    await expect(dialog.getByText("Version 0.3.1 is installed")).toBeVisible();
  });

  test("a failed backup installs nothing, until the person chooses Install without a backup", async ({
    page,
  }) => {
    await page.goto("/?update=required-backup-fails");
    const dialog = required(page);
    await dialog.getByRole("button", { name: "Update now" }).click();
    await expect(dialog.getByTestId("required-update-backup-failed")).toContainText("disk full");
    await expect(dialog.getByRole("button")).toHaveText(["Quit", "Install without a backup", "Try again"]);
    await dialog.getByRole("button", { name: "Install without a backup" }).click();
    await expect(dialog.getByText("Version 0.3.1 is installed")).toBeVisible();
    await expect(dialog.getByTestId("update-backup")).toContainText(
      "No backup was made before this update (you chose to install without one).",
    );
  });

  test("Quit closes the app", async ({ page }) => {
    await page.goto("/?update=required");
    await required(page).getByRole("button", { name: "Quit" }).click();
    expect(await e2e(page).quits()).toBe(1);
  });

  test("a .deb install: a game that is not saved can still be saved", async ({ page }) => {
    await openApp(page, "/?update=required-manual&updateCheck=held&save=fail-first-result");
    await loseAtOnce(page);
    await e2e(page).releaseUpdateCheck();
    const waits = required(page).getByTestId("update-waits-for-save");
    await waits.getByRole("button", { name: "Retry save" }).click();
    await expect(waits).toHaveCount(0);
  });

  test("a .deb install: the download page and Quit", async ({ page }) => {
    await page.goto("/?update=required-manual");
    const dialog = required(page);
    await expect(dialog.getByTestId("required-update-manual")).toContainText(
      "installed from its .deb package",
    );
    await expect(dialog).toContainText(
      "The new .deb package must be installed before 8th Rank can be used again.",
    );
    await expect(dialog.getByRole("button")).toHaveText(["Quit", "Open the download page"]);
    await dialog.getByRole("button", { name: "Open the download page" }).click();
    expect(await e2e(page).openedUrls()).toEqual([
      "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.3.1",
    ]);
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Quit" }).click();
    expect(await e2e(page).quits()).toBe(1);
  });

  test("not confirmed genuine (its download does not match its signature): the app stays usable, with Later", async ({
    page,
  }) => {
    await openApp(page, "/?update=required-unconfirmed");
    const dialog = updateDialog(page);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("update-dialog-critical")).toContainText("Important update");
    expect(await e2e(page).prepares()).toBe(1);
    await expect(required(page)).toHaveCount(0);
    await later(page);
    await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
    await expect(page.getByTestId("game-status")).toHaveText("White to move");
  });

  test("never during a game against the computer: it blocks as soon as the game is over", async ({
    page,
  }) => {
    await openApp(page, "/?update=required&updateCheck=held");
    await page.evaluate(
      (fen) => window.__eighthRankE2e?.startComputerGameFrom(fen, "white"),
      BACK_RANK_MATE_IN_ONE,
    );
    await expect(page.getByTestId("game-status")).toContainText("Your move");
    await e2e(page).releaseUpdateCheck();
    // Confirmed (the notice says so), and the game goes on undisturbed.
    await expect(page.getByTestId("update-notice")).toHaveText("Version 0.3.1 is required");
    await expect.poll(() => e2e(page).prepares()).toBe(1);
    await page.waitForTimeout(200); // it would have blocked by now
    await expect(required(page)).toHaveCount(0);
    await expect(page.getByTestId("board")).toBeVisible();

    // Mate: the game is over (and saved), and it blocks at once, before the game's review.
    await clickMove(page, "a1", "a8");
    await expect(required(page)).toBeVisible();
    await expect(page.getByTestId("board")).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "Review of your game" })).toHaveCount(0);
  });
});
