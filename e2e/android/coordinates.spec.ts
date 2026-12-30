import { expect } from "@playwright/test";
import { test } from "../fixtures";
import { coordinateProblems } from "../helpers";
import { open, PHONES } from "./phone";

/** As e2e/coordinates.spec.ts, on the phone, which places the letters and numbers itself. */
for (const [width, height] of PHONES)
  test(`every letter and number of the board is in its place and can be read at ${width}×${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await open(page);
    expect(await coordinateProblems(page)).toEqual([]);
    await page.getByRole("button", { name: "Flip board" }).click();
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    expect(await coordinateProblems(page)).toEqual([]);
  });
