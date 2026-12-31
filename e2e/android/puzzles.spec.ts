import { expect, test } from "@playwright/test";
import { clickMove } from "../helpers";
import { open, problems } from "./phone";

test("Puzzles on a phone keeps the phase chosen last, and a theme that is gone leaves no empty page", async ({
  page,
}) => {
  const puzzles = page.getByRole("button", { name: "Puzzles", exact: true });
  const phase = page.getByRole("combobox", { name: "Phase" });
  await page.setViewportSize({ width: 360, height: 640 });
  await open(page, [["puzzles.choice", '{"level":"easy","phase":null,"theme":"aThemeOfAnotherVersion"}']]);
  await puzzles.click();
  await expect(page.getByRole("button", { name: "Hint" })).toBeEnabled();
  await phase.click();
  await page.getByRole("option", { name: "Middlegame" }).click();
  await expect(page.getByRole("button", { name: "Hint" })).toBeEnabled();
  await page.reload();
  await puzzles.click();
  await expect(page.getByRole("radio", { name: "Easy" })).toBeChecked();
  await expect(phase).toHaveValue("Middlegame");
});

test("Puzzles on a phone say whose move it is, and nothing moves while a puzzle is played", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await open(page, [["puzzles.choice", '{"level":"easy","phase":"middlegame","theme":null}']]);
  await page.getByRole("button", { name: "Puzzles", exact: true }).click();
  const text = page.getByTestId("puzzle-feedback");
  const hint = page.getByRole("button", { name: "Hint" });
  await expect(text).toHaveText("White to move: find the best move");
  const place = await hint.boundingBox();
  await clickMove(page, "e6", "e5");
  await expect(text).toHaveText("That's not the move. Try again.");
  expect(await hint.boundingBox()).toEqual(place);
  await clickMove(page, "e6", "e7");
  await expect(text).toHaveText("Correct! Keep going.");
  expect(await hint.boundingBox()).toEqual(place);
  await expect(text).toHaveText("White to move: find the best move");
  expect(await hint.boundingBox()).toEqual(place);
});

for (const [width, height] of [
  [360, 640],
  [320, 568],
  [411, 797],
  [712, 360],
] as const)
  test(`after a puzzle its result, its moves and "Next puzzle" are all in view at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await open(page);
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    const inView = async (result: string) => {
      await expect(page.getByTestId("puzzle-feedback")).toHaveAttribute("data-feedback", result);
      for (const part of [
        page.getByTestId("puzzle-feedback"),
        page.getByTestId("move-strip"),
        page.getByTestId("puzzle-rating"),
        page.getByRole("button", { name: "Last move" }),
        page.getByRole("button", { name: "Next puzzle" }),
      ])
        await expect(part).toBeInViewport({ ratio: 0.99 });
      expect(await problems(page, "[data-board-panel]")).toEqual([]);
    };
    await clickMove(page, "b1", "b7");
    // The piece has to be back before a robot takes it again: it clicks within milliseconds.
    await expect(page.getByTestId("puzzle-feedback")).toHaveAttribute("data-feedback", "wrong");
    await clickMove(page, "b1", "b8");
    await inView("failed");
    await page.getByRole("button", { name: "Next puzzle" }).click();
    await clickMove(page, "b1", "b8");
    await inView("solved");
  });
