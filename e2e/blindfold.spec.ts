import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";
import { expectMoves, openApp } from "./helpers";

const spoken = (page: Page) => page.evaluate(() => window.__eighthRankE2e?.spoken() ?? []);
const announcement = (page: Page) => page.getByTestId("blindfold-announcement");
const visiblePieces = (page: Page) => page.locator("cg-board piece:not(.ghost)");

test.describe("blindfold", () => {
  test("against the computer: no pieces, typed moves, the computer's reply said out loud", async ({
    page,
  }) => {
    await openApp(page);
    await page.getByRole("button", { name: "Play the computer" }).click();
    const dialog = page.getByRole("dialog", { name: "Play the computer" });
    await dialog.getByText("White", { exact: true }).click();
    await dialog.getByRole("button", { name: "Start game" }).click();
    await expect(dialog).toBeHidden();

    await expect(visiblePieces(page)).toHaveCount(32);
    await page.getByRole("button", { name: "Blindfold" }).click();
    await expect(visiblePieces(page)).toHaveCount(0);
    const box = page.getByRole("textbox", { name: "Your move" });
    await expect(box).toBeFocused();

    await box.fill("pawn e four");
    await box.press("Enter");
    // The fake engine answers at once. Only its move is said ("e 5"), and shown ("e5").
    await expect(page.getByTestId("blindfold-mover")).toHaveText("Stockfish 19 played");
    const shown = (await announcement(page).textContent()) ?? "";
    await expect.poll(() => spoken(page)).toEqual([shown.replace(/([a-h])([1-8])/g, "$1 $2")]);
    await expect(visiblePieces(page)).toHaveCount(0);

    await box.fill("show board");
    await box.press("Enter");
    await expect(visiblePieces(page)).toHaveCount(32);
    await page.getByRole("button", { name: "Hide pieces" }).click();
    await expect(visiblePieces(page)).toHaveCount(0);

    await box.fill("take it back");
    await box.press("Enter");
    await expect(page.getByTestId("blindfold-feedback")).toHaveText("Taken back.");
    await expectMoves(page, []);
  });

  test("on the free board both sides are typed, and a wrong square is never guessed", async ({ page }) => {
    await openApp(page);
    await page.getByRole("button", { name: "Blindfold" }).click();
    const box = page.getByRole("textbox", { name: "Your move" });
    for (const [phrase, mover, said] of [
      ["e4", "White played", "e4"],
      ["night f six", "Black played", "knight f6"],
    ] as const) {
      await box.fill(phrase);
      await box.press("Enter");
      await expect(announcement(page)).toHaveText(said);
      await expect(page.getByTestId("blindfold-mover")).toHaveText(mover);
    }
    await expect.poll(() => spoken(page)).toEqual(["e 4", "knight f 6"]); // the free board says both sides
    await box.fill("king e five");
    await box.press("Enter");
    await expect(page.getByTestId("blindfold-feedback")).toHaveText(
      '"king e five" is not a legal move here. Did you mean Ke2?',
    );
    await expectMoves(page, ["e4", "Nf6"]);
  });

  test("listening: press I, the model is downloaded once, then a spoken move is played", async ({ page }) => {
    await openApp(page);
    await page.getByRole("button", { name: "Blindfold" }).click();
    await page.evaluate(() => window.__eighthRankE2e?.hear("e four", "knight f six"));
    const box = page.getByRole("textbox", { name: "Your move" });
    await expect(box).toBeFocused();
    await page.keyboard.press("i"); // the box is empty, so I listens instead of typing
    const dialog = page.getByRole("dialog", { name: "Listen to your moves" });
    await expect(dialog).toContainText("148 MB");
    await dialog.getByRole("button", { name: "Download" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("blindfold-feedback")).toHaveText(
      "Listening is ready. Press I and say your move.",
    );

    await page.keyboard.press("i");
    await expect(announcement(page)).toHaveText("e4");
    await expect(page.getByTestId("blindfold-heard")).toHaveText("Heard: “e four”");
    await expect(box).toHaveValue("");
    await page.getByRole("button", { name: "Speak your move" }).click();
    await expect(announcement(page)).toHaveText("knight f6");
    await expectMoves(page, ["e4", "Nf6"]);
  });

  test("the microphone check names the devices and confirms a spoken move", async ({ page }) => {
    await openApp(page);
    await page.getByRole("button", { name: "Blindfold" }).click();
    await page.getByRole("button", { name: "Check microphone" }).click();
    const dialog = page.getByRole("dialog", { name: "Check your microphone and voice" });
    await expect(dialog.getByTestId("mic-check-devices")).toContainText("Microphone: Test microphone");
    await expect(dialog.getByTestId("mic-check-devices")).toContainText("Speaker: Test speaker");
    await dialog.getByRole("button", { name: "Download" }).click(); // the model starts missing
    const asked = ((await dialog.getByTestId("mic-check-target").textContent()) ?? "").slice(1, -1);
    await page.evaluate((phrase) => window.__eighthRankE2e?.hear(phrase), asked);
    await dialog.getByRole("button", { name: "Start" }).click();
    await expect(dialog.getByTestId("mic-check-result")).toHaveText(
      `Heard “${asked}”. Your microphone works.`,
    );
    await dialog.getByRole("button", { name: "Confirm" }).click();
    await expect(dialog).toBeHidden();
    await expectMoves(page, []);
  });
});
