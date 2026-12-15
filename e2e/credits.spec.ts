/**
 * The Credits page, opened from the status bar: what the app ships that
 * others made, with sources and licences (CC BY-SA 4.0 asks for the lichess
 * broadcast games' credit and licence link to be reachable from the app).
 */
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { answerNameQuestion, openApp } from "./helpers";

const e2e = (page: Page) => ({
  openedUrls: () =>
    page.evaluate(() =>
      (window as unknown as { __eighthRankE2e: { openedUrls(): string[] } }).__eighthRankE2e.openedUrls(),
    ),
  holdVoiceDownload: () =>
    page.evaluate(() =>
      (
        window as unknown as { __eighthRankE2e: { holdVoiceDownload(): void } }
      ).__eighthRankE2e.holdVoiceDownload(),
    ),
  releaseVoiceDownload: () =>
    page.evaluate(() =>
      (
        window as unknown as { __eighthRankE2e: { releaseVoiceDownload(): void } }
      ).__eighthRankE2e.releaseVoiceDownload(),
    ),
});

test.describe("credits", () => {
  test("the status bar's Credits link opens the page; the lichess games' licence opens in the browser", async ({
    page,
  }) => {
    await openApp(page);
    await page.getByTestId("link-credits").click();
    await expect(page).toHaveURL(/#\/credits$/);
    await expect(page.getByRole("heading", { name: "Credits" })).toBeVisible();

    const games = page.getByRole("list", { name: "Games, puzzles and openings" });
    const broadcasts = games.getByRole("listitem").filter({ hasText: "lichess.org broadcasts" });
    await expect(broadcasts).toContainText("World Rapid and World Blitz 2024 and 2025");
    await expect(broadcasts).toContainText("8th Rank's copy of these games is also under CC BY-SA 4.0.");
    const licence = broadcasts.getByRole("link", { name: "CC BY-SA 4.0" });
    await expect(licence).toHaveAttribute("href", "https://creativecommons.org/licenses/by-sa/4.0/");
    await licence.click();
    await broadcasts.getByRole("link", { name: "lichess.org/broadcast" }).click();
    expect(await e2e(page).openedUrls()).toEqual([
      "https://creativecommons.org/licenses/by-sa/4.0/",
      "https://lichess.org/broadcast",
    ]);
    await expect(page).toHaveURL(/#\/credits$/); // the window itself never navigates away

    // What voice calls are made with, and the service that carries them.
    const calls = page.getByRole("list", { name: "Voice calls" });
    await expect(
      calls
        .getByRole("listitem")
        .filter({ hasText: "Opus (libopus 1.6.1)" })
        .getByRole("link", { name: "BSD-3-Clause" }),
    ).toHaveAttribute("href", "https://opensource.org/license/bsd-3-clause");
    await expect(calls.getByRole("listitem").filter({ hasText: "Cloudflare Realtime" })).toContainText(
      "An online service, not part of the app (Cloudflare's terms)",
    );

    // Every library, with its version and licence, once the list is opened.
    await page.getByTestId("credits-libraries").click();
    const js = page.getByRole("table", { name: "JavaScript packages" });
    await expect(js.getByRole("row").filter({ hasText: "chessground" })).toContainText("GPL-3.0-or-later");
    await expect(
      page
        .getByRole("table", { name: "Rust crates" })
        .getByRole("row")
        .filter({ hasText: /^tauri/ })
        .first(),
    ).toBeVisible();
  });

  for (const [width, height, fontScale] of [
    [900, 600, 1], // the app's smallest window
    [1280, 800, 1.3], // larger text
  ] as const) {
    test(`the status bar stays on one line at ${width}×${height}, text ×${fontScale}, with an update notice and a voice download showing`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript((scale) => {
        document.addEventListener("DOMContentLoaded", () => {
          document.documentElement.style.fontSize = `${16 * scale}px`;
        });
      }, fontScale);
      await openApp(page, "/?firstrun=1&update=available");
      await answerNameQuestion(page);
      // At first start the voice offer comes first; the update waits as the notice in the status bar.
      await e2e(page).holdVoiceDownload();
      const offer = page.getByTestId("voice-offer");
      await offer.getByRole("button", { name: "Download now" }).click();
      await offer.getByRole("button", { name: "Continue in the background" }).click();

      const bar = page.locator("footer");
      await expect(page.getByTestId("voice-download-status")).toHaveText("Downloading the voice pack: 40%");
      await expect(page.getByTestId("update-notice")).toBeVisible();
      await expect(page.getByTestId("link-credits")).toBeVisible();
      // One line: every part of the bar inside it, none wrapped, none cut off.
      const parts = [
        "engine-status",
        "update-notice",
        "voice-download-status",
        "app-version",
        "link-credits",
      ];
      const box = await bar.boundingBox();
      for (const id of parts) {
        const part = await page.getByTestId(id).boundingBox();
        expect(part, id).not.toBeNull();
        if (!box || !part) continue;
        expect(part.x, id).toBeGreaterThanOrEqual(box.x - 0.5);
        expect(part.x + part.width, id).toBeLessThanOrEqual(box.x + box.width + 0.5);
        expect(part.y, id).toBeGreaterThanOrEqual(box.y - 0.5);
        expect(part.y + part.height, id).toBeLessThanOrEqual(box.y + box.height + 0.5);
      }
      const singleLine = await page.evaluate((ids) => {
        return ids
          .filter((id) => id !== "engine-status") // it may shorten itself with an ellipsis
          .map((id) => {
            const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
            if (!el) return `${id}: missing`;
            const lineHeight = Number.parseFloat(getComputedStyle(el).lineHeight) || el.clientHeight;
            if (el.scrollWidth > el.clientWidth + 1) return `${id}: cut off`;
            return el.getBoundingClientRect().height > lineHeight * 1.6 + 8 ? `${id}: wraps` : null;
          })
          .filter(Boolean);
      }, parts);
      expect(singleLine).toEqual([]);

      await e2e(page).releaseVoiceDownload();
      await expect(page.getByTestId("voice-download-status")).toHaveCount(0);
    });
  }
});
