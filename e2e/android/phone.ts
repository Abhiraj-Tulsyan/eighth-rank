import { expect, type Page } from "@playwright/test";
import { clickMove, likeliestDraws } from "../helpers";

/** What the tests of the phone's screens share: starting it, its sizes, and seeing that text is whole. */

// The owner's phone, a short one, the narrowest, and the owner's held sideways.
export const PHONES = [
  [360, 712],
  [360, 640],
  [320, 568],
  [712, 360],
] as const;

export async function open(page: Page, settings: [string, string][] = [], path = "./") {
  await likeliestDraws(page);
  await page.addInitScript((list) => {
    if (!sessionStorage.getItem("eighth-rank-e2e-settings"))
      sessionStorage.setItem("eighth-rank-e2e-settings", JSON.stringify(list));
  }, settings);
  await page.goto(path);
  // As wide as a phone's Roboto. A computer's own font can be much wider (GitHub's is DejaVu Sans).
  await page.addStyleTag({
    content: ":root { --mantine-font-family: 'Liberation Sans', sans-serif !important; }",
  });
  // The age question, unless `settings` have its answer.
  if (!settings.some(([key]) => key === "play.family.v1"))
    await page.getByRole("button", { name: "Yes", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

/** The names of buttons and windows. */
export type Name = string | RegExp;
export const press = async (page: Page, ...names: Name[]) => {
  for (const name of names) await page.getByRole("button", { name, exact: true }).click();
};
export const tab = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Main" }).getByRole("button", { name });
export const onTab = (page: Page, name: string) =>
  expect(tab(page, name)).toHaveAttribute("aria-current", "page");
export const box = (page: Page, name: Name) => page.getByRole("dialog", { name });

/** The friend (or the network) on the online game made last. */
export const friend = (page: Page, hook: string, ...args: unknown[]) =>
  page.evaluate(
    ([name, list]) => {
      const hooks = window.__eighthRankE2e?.online as unknown as Record<string, (...a: unknown[]) => void>;
      hooks[name as string]?.(...(list as unknown[]));
    },
    [hook, args] as const,
  );

/** A game with a friend who joined; you play White. */
export async function onlineGame(page: Page) {
  await page.getByTestId("online-open").click();
  const dialog = box(page, "Play a friend online");
  await dialog.getByText("White", { exact: true }).click();
  await dialog.getByRole("button", { name: "Create game" }).click();
  await expect(dialog.getByTestId("online-code-text")).toBeVisible();
  await friend(page, "friendJoins");
  await expect(dialog).toHaveCount(0);
}

/** The mark on the Play tab while it is your move online. */
export const marked = (page: Page, on = true) =>
  expect(tab(page, "Play")).toHaveAccessibleDescription(on ? "Your move" : "");

/** Your move online, recorded before the friend answers it (the board tells the app a moment after the click). */
export async function play(page: Page, from: string, to: string) {
  await clickMove(page, from, to);
  await marked(page, false);
}

/** Visible text inside `selector` that is cut, on two lines, or outside the screen. */
export function problems(page: Page, selector: string, oneLine: string[] = []) {
  return page.locator(selector).evaluate((box, single) => {
    const wrong: string[] = [];
    for (const el of box.querySelectorAll<HTMLElement>("p, span, strong, input, button, label")) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(el).visibility === "hidden") continue;
      const name = (el as HTMLInputElement).value || el.textContent || "";
      if (!name.trim()) continue;
      if (r.left < -0.5 || r.right > innerWidth + 0.5 || r.top < -0.5 || r.bottom > innerHeight + 0.5)
        wrong.push(`off the screen: ${name}`);
      if (el.clientWidth && el.scrollWidth > el.clientWidth + 1) wrong.push(`cut: ${name}`);
      if (single.includes(name)) {
        const range = document.createRange();
        range.selectNodeContents(el);
        if (new Set([...range.getClientRects()].map((x) => Math.round(x.bottom / 6))).size > 1)
          wrong.push(`on two lines: ${name}`);
      }
    }
    return wrong;
  }, oneLine);
}
