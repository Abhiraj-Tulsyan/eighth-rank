import type { Page } from "@playwright/test";
import { expect, TEST_ERROR_MARKER, test } from "./fixtures";
import { openApp } from "./helpers";

/**
 * Error reports (docs/error-reports.md) with the relay faked
 * (src/test/e2e/installMocks.ts, `?errorReport=…`). Errors are caused on
 * purpose through the tests' hooks (src/features/errors/TestErrors.tsx).
 */

type Report = { error: { kind: string; module: string; message: string; fingerprint: string } };

const hooks = (page: Page) => ({
  throwError: (message: string) =>
    page.evaluate(
      (m) =>
        (
          window as unknown as { __eighthRankTestErrors: { throwError(m: string): void } }
        ).__eighthRankTestErrors.throwError(m),
      message,
    ),
  rejectPromise: (message: string) =>
    page.evaluate(
      (m) =>
        (
          window as unknown as { __eighthRankTestErrors: { rejectPromise(m: string): void } }
        ).__eighthRankTestErrors.rejectPromise(m),
      message,
    ),
  breakPage: () =>
    page.evaluate(() =>
      (
        window as unknown as { __eighthRankTestErrors: { breakPage(): void } }
      ).__eighthRankTestErrors.breakPage(),
    ),
  panic: () =>
    page.evaluate(() =>
      (
        window as unknown as { __eighthRankTestErrors: { panic(): Promise<void> } }
      ).__eighthRankTestErrors.panic(),
    ),
  sent: () =>
    page.evaluate(() =>
      (window as unknown as { __eighthRankE2e: { sentReports(): Report[] } }).__eighthRankE2e.sentReports(),
    ),
  forgotten: () =>
    page.evaluate(() =>
      (
        window as unknown as { __eighthRankE2e: { forgottenReports(): string[] } }
      ).__eighthRankE2e.forgottenReports(),
    ),
  opened: () =>
    page.evaluate(() =>
      (window as unknown as { __eighthRankE2e: { openedUrls(): string[] } }).__eighthRankE2e.openedUrls(),
    ),
});

/** Opens the app on `path` (the app keeps its page after the "#"). */
async function ready(page: Page, path = "/analysis", mode = "") {
  await openApp(page, `/${mode ? `?errorReport=${mode}` : ""}#${path}`);
  await page.waitForFunction(() => "__eighthRankTestErrors" in window);
}

test.describe("error reports", () => {
  test("sound that cannot be decoded is offered as a report at start, once (0.3.2's AppImage was silent)", async ({
    page,
  }) => {
    await openApp(page, "/?sound=broken");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Something went wrong in Sound");
    await dialog.getByRole("button", { name: "What will be sent" }).click();
    await expect(page.getByTestId("error-report-json")).toContainText(
      "the move sound could not be decoded at start: EncodingError: Unable to decode audio data",
    );
    await dialog.getByRole("button", { name: "Don't send" }).click();
    await expect(dialog).toHaveCount(0);
    // A move's sound failing too is the same problem: no second report.
    await page.getByRole("navigation", { name: "App" }).getByText("Settings").click();
    await page.getByRole("button", { name: "Play the move sound" }).click();
    await page.waitForTimeout(500);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("an error is offered as a report: exactly what is sent is shown, then sent, then the issue", async ({
    page,
  }) => {
    await ready(page);
    await hooks(page).throwError("boom in the analysis board");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Something went wrong in Analysis");
    await expect(dialog).toContainText("Your games and settings are safe.");
    await expect(dialog).toContainText("It becomes a public issue on GitHub");
    await expect(page.getByTestId("error-report-summary")).toHaveText(
      "8th Rank 0.1.0 · Linux ubuntu 24.04 · x86_64 · Analysis",
    );

    // "What will be sent" shows the report itself.
    await expect(page.getByTestId("error-report-json")).toBeHidden();
    await dialog.getByRole("button", { name: "What will be sent" }).click();
    const shown = await page.getByTestId("error-report-json").textContent();
    expect(shown).toContain("boom in the analysis board");

    await dialog.getByRole("button", { name: "Send report" }).click();
    await expect(page.getByTestId("error-report-sent")).toContainText("Your report became issue #123.");
    const sent = await hooks(page).sent();
    expect(sent).toHaveLength(1);
    expect(JSON.parse(shown ?? "")).toEqual(sent[0]); // exactly what was shown

    await page.getByTestId("error-report-issue").click();
    expect(await hooks(page).opened()).toEqual(["https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/123"]);
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();

    // The same error again in this start is not offered again.
    await hooks(page).throwError("boom in the analysis board");
    await page.waitForTimeout(300);
    await expect(page.getByRole("dialog")).toBeHidden();
  });

  test("Don't send sends nothing; a rejected promise is caught too", async ({ page }) => {
    await ready(page, "/puzzles");
    await hooks(page).rejectPromise("nobody handled this");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Something went wrong in Puzzles");
    await dialog.getByRole("button", { name: "Don't send" }).click();
    await expect(dialog).toBeHidden();
    expect(await hooks(page).sent()).toEqual([]);
  });

  test("a page that cannot be drawn shows a calm message, the menu still works, and a report is offered", async ({
    page,
  }) => {
    await ready(page, "/learn");
    await hooks(page).breakPage();
    await expect(page.getByTestId("page-error")).toContainText("This page could not be shown");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Something went wrong in Learn");
    await dialog.getByRole("button", { name: "Send report" }).click();
    await expect(page.getByTestId("error-report-sent")).toBeVisible();
    expect((await hooks(page).sent()).at(0)?.error.kind).toBe("render");
    await dialog.getByRole("button", { name: "Close" }).click();

    await page.getByRole("navigation", { name: "Main" }).getByText("Analysis").click();
    await expect(page.getByTestId("page-error")).toBeHidden();
  });

  test("a Rust panic waiting from before is offered at start; declining removes it", async ({ page }) => {
    await ready(page, "/", "panic");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Something went wrong in Updates");
    await expect(dialog).toContainText("Part of 8th Rank stopped unexpectedly.");
    await dialog.getByRole("button", { name: "Don't send" }).click();
    await expect(dialog).toBeHidden();
    expect(await hooks(page).forgotten()).toHaveLength(1);
    expect(await hooks(page).sent()).toEqual([]);

    // A panic while running is offered at once.
    await hooks(page).panic();
    await expect(page.getByRole("dialog")).toContainText("Something went wrong in Engine");
  });

  test("when the relay cannot be reached, it says so and can try again", async ({ page }) => {
    await ready(page, "/analysis", "fail");
    await hooks(page).throwError("boom");
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Send report" }).click();
    await expect(page.getByTestId("error-report-failed")).toContainText("It could not be sent just now");
    await expect(dialog.getByRole("button", { name: "Try again" })).toBeVisible();
    await dialog.getByRole("button", { name: "Don't send" }).click();
    await expect(dialog).toBeHidden();
  });

  test("a known error says the report was added to its issue", async ({ page }) => {
    await ready(page, "/analysis", "repeat");
    await hooks(page).throwError("known");
    await page.getByRole("dialog").getByRole("button", { name: "Send report" }).click();
    await expect(page.getByTestId("error-report-sent")).toContainText(
      "This error was already reported: your report was added to issue #45.",
    );
  });

  test("'send automatically' is remembered: the next error is sent without asking, with a short notice", async ({
    page,
  }) => {
    await ready(page);
    await hooks(page).throwError("first");
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("checkbox", { name: /Send error reports automatically/ }).check();
    await dialog.getByRole("button", { name: "Send report" }).click();
    await dialog.getByRole("button", { name: "Close" }).click();

    await hooks(page).throwError("second");
    await expect(page.getByText("Error report sent")).toBeVisible();
    await expect(page.getByRole("dialog")).toBeHidden();
    expect((await hooks(page).sent()).map((r) => r.error.message)).toEqual([
      `first ${TEST_ERROR_MARKER}`,
      `second ${TEST_ERROR_MARKER}`,
    ]);

    // The setting shows in Settings, and can be turned off there.
    await page.getByRole("navigation", { name: "App" }).getByText("Settings").click();
    await page.getByRole("tab", { name: "Error reports" }).click();
    const toggle = page.getByTestId("error-reports-auto-send");
    await expect(toggle).toBeChecked();
    await toggle.uncheck({ force: true });
    await expect(toggle).not.toBeChecked();
  });
});
