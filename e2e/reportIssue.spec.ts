import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { openApp } from "./helpers";

/**
 * Report an issue (docs/error-reports.md, "Report an issue") with the relay
 * faked (src/test/e2e/installMocks.ts, `?userReport=…`). Links open nothing
 * here: the addresses asked for are recorded.
 */

const hooks = (page: Page) => ({
  sent: () =>
    page.evaluate(() =>
      (
        window as unknown as {
          __eighthRankE2e: { sentUserReports(): { kind: string; title: string; description: string }[] };
        }
      ).__eighthRankE2e.sentUserReports(),
    ),
  opened: () =>
    page.evaluate(() =>
      (window as unknown as { __eighthRankE2e: { openedUrls(): string[] } }).__eighthRankE2e.openedUrls(),
    ),
});

const menuItem = (page: Page) =>
  page.getByRole("navigation", { name: "App" }).getByRole("button", { name: "Report an issue" });

async function openReport(page: Page, path = "/", mode = "") {
  await openApp(page, `/${mode ? `?userReport=${mode}` : ""}#${path}`);
  await menuItem(page).click();
  const dialog = page.getByRole("dialog", { name: "Report an issue" });
  await expect(dialog.getByTestId("report-issue-about")).toHaveText(
    "Also sent: 8th Rank 0.1.0 · Linux · x86_64",
  );
  return dialog;
}

/** The fields of the GitHub form an address fills in. */
function formFields(url: string): Record<string, string> {
  expect(
    url.startsWith("https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/new?template=bug_report.yml&"),
  ).toBe(true);
  return Object.fromEntries(new URL(url).searchParams.entries());
}

test.describe("Report an issue", () => {
  test("the menu has it under Settings, on every page; it opens over the page", async ({ page }) => {
    await openApp(page);
    const app = page.getByRole("navigation", { name: "App" });
    await expect(app.locator(":scope > *")).toHaveText([
      "Engines",
      "Settings",
      "Report an issue",
      "Request a feature",
    ]);
    for (const path of ["/", "/games", "/analysis", "/puzzles", "/learn/basics", "/engines", "/settings"]) {
      await page.goto(`/#${path}`);
      await menuItem(page).click();
      const dialog = page.getByRole("dialog", { name: "Report an issue" });
      await expect(dialog).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`#${path.replace(/\//g, "\\/")}$`));
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toBeHidden();
    }
  });

  for (const [width, height] of [
    [900, 600], // the app's smallest window
    [1280, 800],
  ] as const) {
    test(`at ${width}×${height} the menu item and the whole dialog are on screen`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await openApp(page, "/#/learn/basics"); // Learn's sections make the menu longest
      await expect(menuItem(page)).toBeInViewport({ ratio: 1 });
      await menuItem(page).click();
      const dialog = page.getByRole("dialog", { name: "Report an issue" });
      for (const name of ["Send", "Cancel"]) {
        await expect(dialog.getByRole("button", { name })).toBeInViewport({ ratio: 1 });
      }
      await expect(dialog.getByRole("textbox", { name: "Title" })).toBeInViewport({ ratio: 1 });
    });
  }

  test("a report is sent as written; then thank you, and its issue opens in the browser", async ({
    page,
  }) => {
    const dialog = await openReport(page, "/analysis");
    await expect(dialog).toContainText(
      "This becomes a public issue on GitHub. Please don't write personal details.",
    );
    await dialog.getByRole("button", { name: "Send" }).click();
    await expect(dialog).toContainText("Please write a title.");
    await expect(dialog).toContainText("Please describe the problem.");
    expect(await hooks(page).sent()).toEqual([]);

    await dialog.getByRole("textbox", { name: "Title" }).fill("The clock keeps running after checkmate");
    await dialog
      .getByRole("textbox", { name: "Description" })
      .fill("I played a friend here.\nAfter the mate the clock ran on.");
    await dialog.getByRole("button", { name: "Send" }).click();
    const done = page.getByRole("dialog", { name: "Sent, thank you" });
    await expect(done.getByTestId("report-issue-sent")).toContainText(
      "Your report is now issue #321 on GitHub.",
    );
    expect(await hooks(page).sent()).toEqual([
      {
        kind: "issue",
        title: "The clock keeps running after checkmate",
        description: "I played a friend here.\nAfter the mate the clock ran on.",
      },
    ]);
    await done.getByTestId("report-issue-link").click();
    expect(await hooks(page).opened()).toEqual(["https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/321"]);
    await done.getByRole("button", { name: "Close" }).click();
    await expect(done).toBeHidden();

    // The next report starts empty.
    await menuItem(page).click();
    await expect(
      page.getByRole("dialog", { name: "Report an issue" }).getByRole("textbox", { name: "Title" }),
    ).toHaveValue("");
  });

  test("offline: it says so, keeps the words; Open on GitHub fills the form, Try again sends", async ({
    page,
  }) => {
    const dialog = await openReport(page, "/", "fail-then-send");
    await dialog.getByRole("textbox", { name: "Title" }).fill("घड़ी रुकती नहीं 🙂");
    await dialog
      .getByRole("textbox", { name: "Description" })
      .fill("Après le mat, l'horloge continue (5+3) & plus.");
    await dialog.getByRole("button", { name: "Send" }).click();
    await expect(dialog.getByTestId("report-issue-failed")).toContainText(
      "8th Rank could not reach the report service. Check your internet connection and try again.",
    );
    await expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue("घड़ी रुकती नहीं 🙂");

    await dialog.getByRole("button", { name: "Open on GitHub" }).click();
    const [url = ""] = await hooks(page).opened();
    expect(formFields(url)).toEqual({
      template: "bug_report.yml",
      title: "घड़ी रुकती नहीं 🙂",
      what: "Après le mat, l'horloge continue (5+3) & plus.\n\n8th Rank 0.1.0 · Linux · x86_64",
      version: "0.1.0",
      os: "Linux",
    });

    await dialog.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByTestId("report-issue-sent")).toBeVisible();
    expect(await hooks(page).sent()).toHaveLength(1);
  });

  for (const [mode, says] of [
    ["too-many-you", "You have already sent the most reports allowed in one day."],
    ["too-many-today", "Many reports were sent today, more than can be taken in one day."],
    ["unavailable", "The report service is not working just now."],
  ] as const) {
    test(`not sent (${mode}): it says why in plain words`, async ({ page }) => {
      const dialog = await openReport(page, "/", mode);
      await dialog.getByRole("textbox", { name: "Title" }).fill("Clock");
      await dialog.getByRole("textbox", { name: "Description" }).fill("Runs on");
      await dialog.getByRole("button", { name: "Send" }).click();
      await expect(dialog.getByTestId("report-issue-failed")).toContainText(says);
      await expect(dialog.getByRole("button", { name: "Try again" })).toBeVisible();
      expect(await hooks(page).sent()).toEqual([]);
    });
  }

  test("Settings → Error reports says what Report an issue and Request a feature send", async ({ page }) => {
    await openApp(page, "/#/settings");
    await page.getByRole("tab", { name: "Error reports" }).click();
    await expect(page.getByTestId("report-issue-privacy")).toHaveText(
      "You can also write to us yourself with Report an issue or Request a feature, at the bottom of the menu. Each sends your words, the version and the kind of computer, and becomes a public issue on GitHub. The address of your computer is never stored.",
    );
  });

  test("Open it on GitHub with long text in other scripts: the address fits, the text is cut with …", async ({
    page,
  }) => {
    const dialog = await openReport(page);
    const long = "शतरंज की घड़ी 🙂 ".repeat(130).trim();
    await dialog.getByRole("textbox", { name: "Title" }).fill("घड़ी");
    await dialog.getByRole("textbox", { name: "Description" }).fill(long);
    await expect(dialog.getByTestId("report-issue-github")).toContainText("GitHub gets only its start");
    await dialog.getByRole("button", { name: "Open it on GitHub instead" }).click();
    const [url = ""] = await hooks(page).opened();
    expect(url.length).toBeLessThanOrEqual(6000);
    const [kept = "", line] = formFields(url).what?.split("\n\n") ?? [];
    expect(line).toBe("8th Rank 0.1.0 · Linux · x86_64");
    expect(kept.endsWith("…")).toBe(true);
    expect(long.startsWith(kept.slice(0, -1))).toBe(true);
    expect(await hooks(page).sent()).toEqual([]);
  });
});
