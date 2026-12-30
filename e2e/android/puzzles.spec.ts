import { expect, test } from "@playwright/test";
import { open } from "./phone";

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
