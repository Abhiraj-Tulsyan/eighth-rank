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
      if (process.env.UPDATE_SHOTS)
        await page.screenshot({ path: `${process.env.UPDATE_SHOTS}/${width}x${height}.png` });
      await install("percent", 100);
      await expect(update).toContainText("Android is installing it, and may ask you first.");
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
  });
}
