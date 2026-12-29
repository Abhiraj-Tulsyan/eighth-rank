import { expect, type Page } from "@playwright/test";
import { test } from "../fixtures";
import { open, PHONES, problems } from "./phone";

/**
 * An old copy that wants to go online: Update, not Retry, and what the update shows, whole on every
 * phone. Android's part is played here; the emulator does it for real (scripts/android-ui.mjs).
 */
type Install = { percent: (n: number) => void; fail: (code: string) => void };
declare global {
  interface Window {
    updates: Install[];
  }
}

/** The app's Rust side and Android: this copy is old, and each install waits for the test. */
async function androidUpdates(page: Page) {
  await page.evaluate(() => {
    const tauri = (window as unknown as { __TAURI_INTERNALS__: { invoke: (...a: unknown[]) => unknown } })
      .__TAURI_INTERNALS__;
    const invoke = tauri.invoke;
    window.updates = [];
    tauri.invoke = (command, args, ...rest) => {
      if (command === "online_gate")
        return Promise.resolve({
          kind: "updateNeeded",
          update: { version: "0.3.1", currentVersion: "0.1.0" },
        });
      if (command === "classroom_open")
        return Promise.reject({
          kind: "update",
          message: "Going online needs the newest 8th Rank (0.3.1). You have 0.1.0.",
        });
      if (command === "android_update_cancel") return Promise.resolve();
      if (command !== "android_update") return invoke(command, args, ...rest);
      const { install, onProgress } = args as {
        install: boolean;
        onProgress: { onmessage: (n: number) => void };
      };
      if (!install) return Promise.resolve("available");
      return new Promise((_, reject) => {
        window.updates.push({ percent: (n) => onProgress.onmessage(n), fail: reject });
      });
    };
  });
}

for (const [width, height] of PHONES) {
  test.describe(`a phone of ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test("Online on an old copy: Update downloads and installs the new one", async ({ page }) => {
      await open(page, [["player.name", '"Asha"']]);
      await androidUpdates(page);
      await page.getByRole("button", { name: "Online", exact: true }).click();
      const online = page.getByRole("dialog", { name: "Play a friend online" });
      await expect(online).toContainText("Online play needs the newest 8th Rank (0.3.1). You have 0.1.0.");
      await expect(online).toHaveCSS("opacity", "1");
      await expect(online.getByRole("button", { name: "Retry" })).toHaveCount(0);
      expect(await problems(page, '[role="dialog"]')).toEqual([]);
      await online.getByRole("button", { name: "Update" }).click();
      const update = page.getByRole("dialog", { name: "Update 8th Rank" });
      await expect(update).toContainText("Looking for the newest version…");
      await expect(online).toHaveCount(0);
      await expect(update).toHaveCSS("opacity", "1");
      const install = (does: "percent" | "fail", what: number | string) =>
        page.evaluate(([d, w]) => window.updates.at(-1)?.[d as "percent"](w as number), [
          does,
          what,
        ] as const);
      await expect.poll(() => page.evaluate(() => window.updates.length)).toBe(1);
      await install("percent", 42);
      await expect(update).toContainText("Downloading, 42%");
      const bar = update.getByRole("progressbar");
      await expect(bar).toHaveAttribute("aria-valuenow", "42");
      expect(await problems(page, '[role="dialog"]')).toEqual([]);
      await install("percent", 100);
      await expect(update).toContainText("Android is installing it, and may ask you first.");
      await install("percent", 101);
      await expect(update.getByRole("button", { name: "Show Android's question" })).toBeVisible();
      expect(await problems(page, '[role="dialog"]')).toEqual([]);
      await install("fail", "space");
      await expect(update).toContainText("There is not enough free space on this phone for the update.");
      expect(await problems(page, '[role="dialog"]')).toEqual([]);
      await update.getByRole("button", { name: "Try again" }).click();
      await expect.poll(() => page.evaluate(() => window.updates.length)).toBe(2);
      await install("percent", 0);
      await expect(update).toContainText("Downloading, 0%");
      await update.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(page.getByText("White to move")).toBeVisible();
    });

    test("a result that is not saved: Update waits for Retry save", async ({ page }) => {
      await open(page, [["player.name", '"Asha"']], "./?save=fail-first-result");
      await androidUpdates(page);
      // The computer's first move is mate, and the disk is full just then.
      await page.evaluate(() =>
        window.__eighthRankE2e?.startComputerGameFrom("k7/8/8/8/8/8/r5PP/7K b - - 0 1", "white"),
      );
      await page.getByRole("button", { name: "Rematch" }).click();
      // Its notice is closed without a retry: the game still waits.
      const notice = page.getByRole("alert").filter({ hasText: "Previous game not saved" });
      await notice.getByRole("button").last().click();
      await expect(notice).toHaveCount(0);
      await page.getByRole("button", { name: "Online", exact: true }).click();
      await page
        .getByRole("dialog", { name: "Play a friend online" })
        .getByRole("button", { name: "Update" })
        .click();
      const update = page.getByRole("dialog", { name: "Update 8th Rank" });
      await expect(update).toContainText("A game is not saved yet, and an update closes 8th Rank.");
      await expect(update).toHaveCSS("opacity", "1");
      expect(await problems(page, '[role="dialog"]')).toEqual([]);
      await update.getByRole("button", { name: "Retry save" }).click();
      await expect(update).toContainText("Your game is saved.");
      expect(await problems(page, '[role="dialog"]')).toEqual([]);
      expect(await page.evaluate(() => window.updates.length)).toBe(0);
      await update.getByRole("button", { name: "Update" }).click();
      await expect.poll(() => page.evaluate(() => window.updates.length)).toBe(1);
    });

    test("Sessions on an old copy: Update starts it there too", async ({ page }) => {
      await open(page, [["player.name", '"Asha"']]);
      await androidUpdates(page);
      await page.getByRole("button", { name: "Sessions", exact: true }).click();
      await page.getByTestId("session-code-input").fill("7KQ2-M9XA-3FD8");
      await page.getByTestId("session-join").click();
      await expect(page.getByTestId("session-error")).toContainText("needs the newest 8th Rank (0.3.1)");
      const button = page.getByRole("button", { name: "Update", exact: true });
      await expect(button).toBeInViewport({ ratio: 0.99 });
      expect(await problems(page, '[data-testid="sessions-start"]')).toEqual([]);
      await button.click();
      const update = page.getByRole("dialog", { name: "Update 8th Rank" });
      await expect(update).toContainText("Looking for the newest version…");
      await expect(update).toHaveCSS("opacity", "1");
      expect(await problems(page, '[role="dialog"]')).toEqual([]);
      await update.getByRole("button", { name: "Cancel" }).click();
      await expect(update).toHaveCount(0);
    });
  });
}
