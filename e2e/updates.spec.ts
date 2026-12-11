import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { openApp } from "./helpers";

/**
 * Settings → Updates and the start-up update check, with the updater
 * mocked (src/test/e2e/installMocks.ts, `?update=…`; the app is 0.1.0 there).
 * Links open nothing: the test reads the addresses the app asked for.
 */

type Hooks = {
  openedUrls(): string[];
  updateChecks(): number;
  restarts(): number;
  holdInstall(): void;
  releaseInstall(): void;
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
    holdInstall: () => call("holdInstall"),
    releaseInstall: () => call("releaseInstall"),
  };
};

/** Settings → Updates (and About for the Support link). */
async function openSettings(page: Page, tab = "Updates") {
  await page.getByRole("navigation", { name: "App" }).getByText("Settings").click();
  await page.getByRole("tab", { name: tab }).click();
  await expect(page.getByRole("tab", { name: tab })).toHaveAttribute("aria-selected", "true");
}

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

  test("nothing is installed when the backup fails, until the person chooses to", async ({ page }) => {
    await openApp(page, "/?update=backup-fails");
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
    await openSettings(page);
    await page.getByRole("button", { name: "Download and install" }).click();
    await expect(page.getByTestId("update-failure")).toContainText("Nothing was changed.");
    await expect(page.getByTestId("update-failure")).toContainText("signature verification failed");
  });

  test("a .deb install is sent to the release page", async ({ page }) => {
    await openApp(page, "/?update=manual");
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
  test("a newer version: a small notice in the status bar opens Settings → About", async ({ page }) => {
    await openApp(page, "/?update=available");
    const notice = page.getByTestId("update-notice");
    await expect(notice).toHaveText("Version 0.3.1 is available");
    expect(await e2e(page).updateChecks()).toBe(1);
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
