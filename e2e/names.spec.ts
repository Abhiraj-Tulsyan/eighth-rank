// Your name (0.8.4; owner, 2026-12-15): asked once at the first start, before the voice download,
// changed any time in Settings, and told to Rust (online_my_name), which sends it to each friend
// whose app takes names. The window's side; Rust's is tested in src-tauri/src/online.
import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";
import { openApp } from "./helpers";

const myNames = (page: Page) => page.evaluate(() => window.__eighthRankE2e?.myNames() ?? []);

test.describe("your name", () => {
  test("first start: asked before the voice download; Save keeps it cleaned, Settings shows it, never asked again", async ({
    page,
  }) => {
    await openApp(page, "/?firstrun=1");
    const ask = page.getByTestId("name-ask");
    await expect(ask).toBeVisible();
    await expect(page.getByTestId("voice-offer")).toHaveCount(0);
    await expect(ask.getByRole("button", { name: "Save" })).toBeDisabled();
    await ask.getByRole("textbox").fill("  Asha   Rao ");
    await ask.getByRole("button", { name: "Save" }).click();
    await expect(ask).toHaveCount(0);
    // Then the voice download, as at every first start.
    const offer = page.getByTestId("voice-offer");
    await expect(offer).toBeVisible();
    await offer.getByRole("button", { name: "Not now" }).click();
    expect(await myNames(page)).toEqual(["Asha Rao"]);
    await page.getByRole("navigation", { name: "App" }).getByRole("link", { name: "Settings" }).click();
    await expect(page.getByRole("textbox", { name: "Your name" })).toHaveValue("Asha Rao");
    // Asked once: the next start does not ask.
    await openApp(page, "/?firstrun=1");
    await expect(page.getByTestId("board")).toBeVisible();
    await expect(ask).toHaveCount(0);
  });

  test("an online game that went on by itself at start: the name is asked once it is over, never over it", async ({
    page,
  }) => {
    await openApp(page, "/?firstrun=1&online=running");
    await expect(page.getByTestId("online-return")).toBeVisible();
    await page.waitForTimeout(300); // the question would have come by now
    await expect(page.getByTestId("name-ask")).toHaveCount(0);
    await page.evaluate(() => {
      const hooks = window.__eighthRankE2e?.online;
      hooks?.select(1);
      hooks?.friendResigns();
    });
    await expect(page.getByTestId("name-ask")).toBeVisible();
  });

  test("Settings: a name typed there is kept when the field is left, at most 20 characters; emptied, there is none", async ({
    page,
  }) => {
    await openApp(page);
    await page.getByRole("navigation", { name: "App" }).getByRole("link", { name: "Settings" }).click();
    const field = page.getByRole("textbox", { name: "Your name" });
    await field.fill("Ravi");
    await field.press("Tab");
    await expect.poll(() => myNames(page)).toEqual(["Ravi"]);
    await field.fill("abcdefghijklmnopqrstuvwxyz");
    await expect(field).toHaveValue("abcdefghijklmnopqrst");
    await field.fill("");
    await field.press("Enter");
    await expect.poll(() => myNames(page)).toEqual(["Ravi", null]);
  });
});
