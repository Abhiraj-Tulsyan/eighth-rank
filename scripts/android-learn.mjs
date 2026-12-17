// Each exercise runs in a fresh test AVD app profile. Visit the actual screens
// through Learn so a missing link or an obscured button fails the walkthrough.
import { strict as assert } from "node:assert";
import { expect } from "@playwright/test";

const slug = (s) =>
  s
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replace(/-$/, "");
export async function walkLearn({ exercise, shot, fits, centered }) {
  async function page(p, name, board = true) {
    if (board) {
      await expect(p.locator("cg-board")).toBeVisible();
      await centered(p);
    }
    await shot(p, name);
    await fits(p);
  }
  const items = (p, name) => p.getByRole("list", { name, exact: true }).getByRole("button");
  const section = async (click, name) => {
    await click("Learn");
    await click(name);
  };
  for (const [sectionName, list, back] of [
    ["Basics", "Basics lessons", "Back to the lessons"],
    ["Theoretical draws", "Theoretical draws lessons", "Back to the lessons"],
    ["Endgames", "Endgame positions", "Back to the endgames"],
  ]) {
    await exercise(`Learn tour ${sectionName}`, async ({ p, click }) => {
      await section(click, sectionName);
      const rows = items(p, list);
      await rows.first().waitFor();
      const count = await rows.count();
      assert(count > 1);
      for (let i = 0; i < count; i++) {
        const item = rows.nth(i);
        const name = await item.getAttribute("aria-label");
        await item.click();
        await page(p, `71-${slug(sectionName)}-${String(i + 1).padStart(2, "0")}-${slug(name)}`);
        await click(back);
      }
    });
  }
  for (const [group, modes] of [
    ["Find the square"],
    ["Name the square"],
    ["Light or dark"],
    ["Piece moves", ["Play the move", "Every square it reaches"]],
    ["Diagonals", ["Same diagonal?", "Which shares it?", "Name the diagonal"]],
    ["Piece distance"],
    ["Checks and captures"],
    ["Remember a position"],
    ["Moves in your head"],
  ]) {
    await exercise(`Learn tour vision ${group}`, async ({ p, click, button }) => {
      await section(click, "Board vision");
      await click(group);
      for (const mode of modes ?? [group]) {
        const name = `72-${slug(group)}${modes ? `-${slug(mode)}` : ""}`;
        if (modes) await p.getByText(mode, { exact: true }).click();
        await expect(button("Start")).toBeVisible();
        if (group === "Piece moves") await expect(button("Start")).toBeInViewport({ ratio: 0.95 });
        await page(p, `${name}-1-setup`, false);
        await click("Start");
        await expect(p.getByTestId("vision-counter")).toBeVisible();
        await expect(p.getByTestId("vision-side-flash")).toHaveCount(0);
        await page(p, `${name}-2-play`);
        if (group === "Checks and captures") {
          await expect(p.getByTestId("vision-words")).toHaveText(/to move · Step 1 of 2/);
          await expect(p.getByRole("button", { name: /Done.*checks/ })).toBeInViewport({ ratio: 0.95 });
        }
        if (group === "Remember a position") {
          if (await button("Hide it now").isVisible()) await click("Hide it now");
          await expect(button("Check")).toBeVisible();
          await page(p, `${name}-3-place`);
          await click("Check");
          await expect(p.getByTestId("memory-score")).toBeVisible();
          await page(p, `${name}-4-score`);
          await expect(button("Next position")).toBeInViewport({ ratio: 0.98 });
        }
        if (group === "Find the square" || group === "Light or dark") {
          const prompt = p.getByTestId("vision-prompt");
          await expect(prompt).toHaveText(/^[a-h][1-8]$/);
          const box = await prompt.boundingBox();
          const board = await p.locator("cg-board").boundingBox();
          assert(
            Math.abs(box.x + box.width / 2 - board.x - board.width / 2) < 3,
            "Square name should be centred",
          );
          await expect(p.getByText("Light or dark?", { exact: true })).toHaveCount(0);
        }
        if (modes) await click("Stop the session");
      }
    });
  }
  for (const list of ["Puzzle path steps", "Checkmate patterns"]) {
    await exercise(`Learn tour ${list}`, async ({ p, click }) => {
      await section(click, "Tactics and mates");
      if (list === "Checkmate patterns") await p.getByText(list, { exact: true }).click();
      const rows = items(p, list);
      await rows.first().waitFor();
      const base = `73-${slug(list)}`;
      await page(p, `${base}-list`, false);
      const count = await rows.count();
      for (let i = count - 1; i >= 0; i--) {
        const item = rows.nth(i);
        const name = await item.getAttribute("aria-label");
        await item.click();
        await expect(p.getByTestId("tactics-explanation")).toBeVisible();
        const topic = `${base}-${String(i + 1).padStart(2, "0")}-${slug(name)}`;
        await page(p, topic);
        await p.getByRole("button", { name: /^Solve \d+ puzzles/ }).click();
        await expect(p.getByTestId("tactics-counter")).toBeVisible({ timeout: 30000 });
        await page(p, `${topic}-solve`);
        if (i > 0) {
          await p.getByRole("button", { name: /^Back to the / }).click();
          await expect(p.getByTestId("tactics-topic")).toBeVisible();
          await p.getByRole("button", { name: /^Back to the / }).click();
        }
      }
      await click("Solution");
      await page(p, `${base}-solution`);
      await expect(p.getByTestId("puzzle-steps").locator("button").first()).toBeInViewport({ ratio: 0.98 });
      await expect(p.getByRole("button", { name: "Next puzzle" })).toBeInViewport({ ratio: 0.98 });
      await click("Last move");
      await expect(p.getByTestId("move-strip").locator('[aria-current="step"]')).toBeInViewport({
        ratio: 0.98,
      });
    });
  }
  await exercise("Learn tour Openings", async ({ p, click, touch }) => {
    await section(click, "Openings");
    const search = p.getByRole("textbox", { name: "Search openings" });
    await search.fill("Sicilian");
    await items(p, "Search results").first().waitFor();
    await page(p, "74-openings-search", false);
    await click("Clear search");
    await items(p, "Opening families").first().click();
    await items(p, "Alekhine Defense").first().waitFor();
    await page(p, "74-openings-family", false);
    await items(p, "Alekhine Defense").first().click();
    await click("Practise as White");
    await page(p, "74-openings-practice");
    await touch("d2", "d4");
    const feedback = p.getByTestId("practice-status");
    await expect(feedback).toBeVisible();
    const show = p.getByRole("button", { name: "Show move", exact: true });
    await expect(show).toBeInViewport({ ratio: 0.99 });
    assert(
      await feedback.evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
      "Clipped opening feedback",
    );
    await page(p, "74-openings-feedback");
  });
  for (const tab of ["Matches", "World Rapid", "World Blitz"]) {
    await exercise(`Learn tour ${tab}`, async ({ p, click }) => {
      await section(click, "Championships");
      await p.getByRole("tab", { name: tab }).click();
      const base = `75-${slug(tab)}`;
      const lists =
        tab === "Matches" ? ["World Championship matches", "Games"] : [`${tab} editions`, "Rounds", "Boards"];
      for (const label of lists) {
        const first = items(p, label).first();
        await first.waitFor();
        await page(p, `${base}-${slug(label)}`, false);
        await first.click();
      }
      await expect(p.getByTestId("move-strip").getByRole("button").first()).toBeInViewport({ ratio: 0.95 });
      await page(p, `${base}-play`);
    });
  }
}
