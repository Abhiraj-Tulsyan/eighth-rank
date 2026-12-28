import { expect, type Page } from "@playwright/test";
import { likeliestDraws } from "../helpers";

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
  await page.getByRole("button", { name: "Yes", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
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
