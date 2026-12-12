import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { openApp } from "./helpers";

/**
 * Request a feature (docs/error-reports.md, "Request a feature"): the same
 * dialog as Report an issue, with its own words, sent as a feature request,
 * with the relay faked (src/test/e2e/installMocks.ts, `?userReport=…`). Links
 * open nothing here: the addresses asked for are recorded.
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

const menu = (page: Page) => page.getByRole("navigation", { name: "App" });
const menuItem = (page: Page) => menu(page).getByRole("button", { name: "Request a feature" });
const idea = (dialog: ReturnType<Page["getByRole"]>) => dialog.getByRole("textbox", { name: "Your idea" });
const helps = (dialog: ReturnType<Page["getByRole"]>) =>
  dialog.getByRole("textbox", { name: "What would it help you do?" });

async function openRequest(page: Page, path = "/", mode = "") {
  await openApp(page, `/${mode ? `?userReport=${mode}` : ""}#${path}`);
  await menuItem(page).click();
  const dialog = page.getByRole("dialog", { name: "Request a feature" });
  await expect(dialog.getByTestId("request-feature-about")).toHaveText(
    "Also sent: 8th Rank 0.1.0 · Linux · x86_64",
  );
  return dialog;
}

/** The fields of GitHub's feature-request form that an address fills in. */
function featureForm(url: string): Record<string, string> {
  expect(
    url.startsWith("https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/new?template=feature_request.yml&"),
  ).toBe(true);
  return Object.fromEntries(new URL(url).searchParams.entries());
}

test.describe("Request a feature", () => {
  test("the menu has it under Report an issue, with a bulb, on every page; it opens over the page", async ({
    page,
  }) => {
    await openApp(page);
    await expect(menu(page).locator(":scope > *")).toHaveText([
      "Engines",
      "Settings",
      "Report an issue",
      "Request a feature",
    ]);
    await expect(menuItem(page).locator("svg.tabler-icon-bulb")).toBeVisible();
    for (const path of ["/", "/games", "/analysis", "/puzzles", "/learn/basics", "/engines", "/settings"]) {
      await page.goto(`/#${path}`);
      await menuItem(page).click();
      const dialog = page.getByRole("dialog", { name: "Request a feature" });
      await expect(dialog).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(1);
      await expect(page).toHaveURL(new RegExp(`#${path.replace(/\//g, "\\/")}$`));
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toBeHidden();
    }
  });

  test("in the smallest window (900×600) the menu needs no scrollbar, and the four items below stay on screen", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 600 });
    const scrolls = () =>
      page.getByRole("navigation", { name: "Main" }).evaluate((nav) => {
        const box = nav.closest(".mantine-ScrollArea-viewport");
        return box ? box.scrollHeight > box.clientHeight + 1 : true;
      });
    for (const path of ["/", "/games", "/analysis", "/puzzles", "/engines", "/settings"]) {
      await openApp(page, `/#${path}`);
      expect(await scrolls(), `the menu scrolls on ${path}`).toBe(false);
      for (const name of ["Engines", "Settings", "Report an issue", "Request a feature"]) {
        await expect(menu(page).getByText(name, { exact: true })).toBeInViewport({ ratio: 1 });
      }
    }
    // Learn's sections make the menu longest: they scroll (as before), the items below do not move away.
    await openApp(page, "/#/learn/basics");
    for (const name of ["Engines", "Settings", "Report an issue", "Request a feature"]) {
      await expect(menu(page).getByText(name, { exact: true })).toBeInViewport({ ratio: 1 });
    }
  });

  for (const [width, height] of [
    [900, 600],
    [1280, 800],
  ] as const) {
    test(`at ${width}×${height} the whole dialog is on screen`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await openApp(page, "/#/learn/basics");
      await menuItem(page).click();
      const dialog = page.getByRole("dialog", { name: "Request a feature" });
      for (const name of ["Send", "Cancel"]) {
        await expect(dialog.getByRole("button", { name })).toBeInViewport({ ratio: 1 });
      }
      await expect(idea(dialog)).toBeInViewport({ ratio: 1 });
      await expect(helps(dialog)).toBeInViewport({ ratio: 1 });
    });
  }

  test("an idea is sent as a feature request; then thank you, and its issue opens in the browser", async ({
    page,
  }) => {
    const dialog = await openRequest(page, "/puzzles");
    await expect(dialog).toContainText(
      "Missing something, or have an idea that would help you learn? Tell the people who make 8th Rank. No account needed.",
    );
    await expect(dialog).toContainText(
      "This becomes a public issue on GitHub. Please don't write personal details.",
    );
    await expect(idea(dialog)).toHaveAttribute(
      "placeholder",
      "For example: Practise endgames against the clock",
    );
    await dialog.getByRole("button", { name: "Send" }).click();
    await expect(dialog).toContainText("Please write your idea.");
    await expect(dialog).toContainText("Please say what it would help you do.");
    expect(await hooks(page).sent()).toEqual([]);

    await idea(dialog).fill("Practise endgames against the clock");
    await helps(dialog).fill("I lose won endgames when my time runs low.\nI want to practise them.");
    await dialog.getByRole("button", { name: "Send" }).click();
    const done = page.getByRole("dialog", { name: "Sent, thank you" });
    await expect(done.getByTestId("request-feature-sent")).toContainText(
      "Your idea is now issue #322 on GitHub. The people who work on 8th Rank will read it.",
    );
    expect(await hooks(page).sent()).toEqual([
      {
        kind: "feature",
        title: "Practise endgames against the clock",
        description: "I lose won endgames when my time runs low.\nI want to practise them.",
      },
    ]);
    await done.getByTestId("request-feature-link").click();
    expect(await hooks(page).opened()).toEqual(["https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/322"]);
    await done.getByRole("button", { name: "Close" }).click();
    await expect(done).toBeHidden();

    // The next idea starts empty; Report an issue was never touched.
    await menuItem(page).click();
    await expect(idea(page.getByRole("dialog", { name: "Request a feature" }))).toHaveValue("");
  });

  test("Open it on GitHub instead opens the feature-request form filled in, and sends nothing", async ({
    page,
  }) => {
    const dialog = await openRequest(page);
    await idea(dialog).fill("घड़ी के साथ अंत का खेल 🙂");
    await helps(dialog).fill("Après le mat (5+3) & plus: practise endgames.");
    await expect(dialog.getByTestId("request-feature-github")).toHaveText(
      "Want to add screenshots? Open it on GitHub instead (needs a GitHub account).",
    );
    await dialog.getByRole("button", { name: "Open it on GitHub instead" }).click();
    const [url = ""] = await hooks(page).opened();
    expect(featureForm(url)).toEqual({
      template: "feature_request.yml",
      title: "घड़ी के साथ अंत का खेल 🙂",
      problem: "Après le mat (5+3) & plus: practise endgames.\n\n8th Rank 0.1.0 · Linux · x86_64",
      idea: "घड़ी के साथ अंत का खेल 🙂",
    });
    expect(await hooks(page).sent()).toEqual([]);
  });

  test("offline: it says so, keeps the idea; Open on GitHub fills the feature form, Try again sends", async ({
    page,
  }) => {
    const dialog = await openRequest(page, "/", "fail-then-send");
    await idea(dialog).fill("Endgames on the clock");
    await helps(dialog).fill("Practise them");
    await dialog.getByRole("button", { name: "Send" }).click();
    await expect(dialog.getByTestId("request-feature-failed")).toContainText(
      "8th Rank could not reach the report service. Check your internet connection and try again.",
    );
    await expect(dialog.getByTestId("request-feature-failed")).toContainText("What you wrote is still here.");
    await expect(idea(dialog)).toHaveValue("Endgames on the clock");

    // Closed and opened again (the app is not left): the words are still there.
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await menuItem(page).click();
    await expect(idea(dialog)).toHaveValue("Endgames on the clock");
    await expect(helps(dialog)).toHaveValue("Practise them");
    await dialog.getByRole("button", { name: "Send" }).click();
    await expect(dialog.getByTestId("request-feature-failed")).toBeHidden();
    await expect(page.getByTestId("request-feature-sent")).toBeVisible();
    expect((await hooks(page).sent()).map((r) => r.kind)).toEqual(["feature"]);
  });

  test("Open on GitHub, after a failure, opens the feature form", async ({ page }) => {
    const dialog = await openRequest(page, "/", "unavailable");
    await idea(dialog).fill("Endgames on the clock");
    await helps(dialog).fill("Practise them");
    await dialog.getByRole("button", { name: "Send" }).click();
    await expect(dialog.getByTestId("request-feature-failed")).toContainText(
      "The report service is not working just now.",
    );
    await dialog.getByRole("button", { name: "Open on GitHub" }).click();
    const [url = ""] = await hooks(page).opened();
    expect(featureForm(url)).toMatchObject({ title: "Endgames on the clock", idea: "Endgames on the clock" });
  });

  for (const [mode, says] of [
    ["too-many-you", "You have already sent the most reports and ideas allowed in one day."],
    ["too-many-today", "Many reports and ideas were sent today, more than can be taken in one day."],
    ["too-many-now", "You sent several reports and ideas just now. Please wait a minute and try again."],
  ] as const) {
    test(`not sent (${mode}): the shared limit is said in plain words`, async ({ page }) => {
      const dialog = await openRequest(page, "/", mode);
      await idea(dialog).fill("Endgames on the clock");
      await helps(dialog).fill("Practise them");
      await dialog.getByRole("button", { name: "Send" }).click();
      await expect(dialog.getByTestId("request-feature-failed")).toContainText(says);
      await expect(dialog.getByRole("button", { name: "Try again" })).toBeVisible();
      expect(await hooks(page).sent()).toEqual([]);
    });
  }

  test("Report an issue and Request a feature keep their own words", async ({ page }) => {
    const feature = await openRequest(page);
    await idea(feature).fill("Endgames on the clock");
    await feature.getByRole("button", { name: "Cancel" }).click();
    await menu(page).getByRole("button", { name: "Report an issue" }).click();
    const issue = page.getByRole("dialog", { name: "Report an issue" });
    await expect(issue.getByRole("textbox", { name: "Title" })).toHaveValue("");
    await issue.getByRole("textbox", { name: "Title" }).fill("Clock");
    await issue.getByRole("textbox", { name: "Description" }).fill("Runs on");
    await issue.getByRole("button", { name: "Send" }).click();
    await expect(page.getByTestId("report-issue-sent")).toBeVisible();
    await page
      .getByRole("dialog", { name: "Sent, thank you" })
      .getByRole("button", { name: "Close" })
      .click();

    await menuItem(page).click();
    await expect(idea(feature)).toHaveValue("Endgames on the clock");
    expect(await hooks(page).sent()).toEqual([{ kind: "issue", title: "Clock", description: "Runs on" }]);
  });
});
