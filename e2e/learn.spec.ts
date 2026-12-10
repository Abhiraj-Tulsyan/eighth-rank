import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { clickMove, expectMoves, moves, openApp } from "./helpers";

async function openLearn(page: Page) {
  await openApp(page);
  await page.getByRole("navigation", { name: "Main" }).getByText("Learn").click();
  await expect(page.getByRole("tab", { name: "Openings" })).toHaveAttribute("aria-selected", "true");
}

async function openRuyLopez(page: Page) {
  await page.getByLabel("Search openings").fill("C60");
  await page.getByRole("button", { name: "C60 Ruy Lopez", exact: true }).click();
  await expect(page.getByTestId("opening-name")).toHaveText("C60 Ruy Lopez");
}

const arrows = (page: Page) => page.locator('[data-testid="board"] svg.cg-shapes line');

test.describe("learn: openings", () => {
  test("browses the families and steps through an opening's moves", async ({ page }) => {
    await openLearn(page);
    await page.getByRole("button", { name: "Ruy Lopez", exact: true }).click();
    await expect(page.getByRole("list", { name: "Ruy Lopez" })).toBeVisible();
    await page.getByRole("button", { name: "All families" }).click();
    await openRuyLopez(page);
    await expectMoves(page, ["e4", "e5", "Nf3", "Nc6", "Bb5"]);
    const current = page.locator('[aria-label="Moves"] [data-current]');
    await expect(current).toHaveText("Bb5"); // it opens at the opening's position
    await page.keyboard.press("ArrowLeft");
    await expect(current).toHaveText("Nc6");
    await page.getByRole("button", { name: "First move" }).click();
    await expect(current).toHaveCount(0);
  });

  test("practises an opening: a wrong move goes back, the book answers, the line completes", async ({
    page,
  }) => {
    await openLearn(page);
    await openRuyLopez(page);
    await page.getByRole("button", { name: "Practise as White" }).click();
    await expect(page.getByText("No moves yet")).toBeVisible();

    await clickMove(page, "d2", "d4");
    await expect(page.getByTestId("practice-status")).toHaveText(/Not the book move — try again/);
    expect(await moves(page)).toEqual([]);
    await page.getByRole("button", { name: "Show move" }).click();
    await expect(arrows(page)).toHaveCount(1); // e2 → e4

    await clickMove(page, "e2", "e4");
    await expectMoves(page, ["e4", "e5"]); // the book's reply comes by itself
    await expect(arrows(page)).toHaveCount(0);
    await clickMove(page, "g1", "f3");
    await expectMoves(page, ["e4", "e5", "Nf3", "Nc6"]);
    await clickMove(page, "f1", "b5");
    await expect(page.getByTestId("practice-status")).toHaveText("Line complete");
  });

  test("practising as Black, the book plays White's moves", async ({ page }) => {
    await openLearn(page);
    await openRuyLopez(page);
    await page.getByRole("button", { name: "Practise as Black" }).click();
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await expectMoves(page, ["e4"]);
    await clickMove(page, "e7", "e5");
    await expectMoves(page, ["e4", "e5", "Nf3"]);
  });

  test("opens an opening in Analysis", async ({ page }) => {
    await openLearn(page);
    await openRuyLopez(page);
    await page.getByRole("button", { name: "Open in Analysis" }).click();
    await expect(page.getByRole("heading", { name: "Analysis" })).toBeVisible();
    await expect(page.locator('[aria-label="Moves"] [data-current]')).toHaveText("Bb5");
  });
});

test.describe("learn: endgames", () => {
  test("plays a position against the computer, then starts it again", async ({ page }) => {
    await openLearn(page);
    await page.getByRole("tab", { name: "Endgames" }).click();
    await page.getByRole("button", { name: "Queen checkmate" }).click();
    await expect(page.getByTestId("endgame-name")).toHaveText("Queen checkmate");
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "white");

    await clickMove(page, "e1", "e2");
    // The test engine answers with Black's first legal king move.
    await expect.poll(async () => (await moves(page)).length).toBe(2);
    expect((await moves(page))[0]).toBe("Qe2");
    await page.getByRole("button", { name: "Restart" }).click();
    await expectMoves(page, []);
    await page.getByRole("button", { name: "Next position" }).click();
    await expect(page.getByTestId("endgame-name")).toHaveText("Rook checkmate");
  });

  test("a draw position counts the moves, and the computer starts when it has the move", async ({ page }) => {
    await openLearn(page);
    await page.getByRole("tab", { name: "Endgames" }).click();
    await page.getByRole("button", { name: "Queen vs c-pawn (draw)" }).click();
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await expect.poll(async () => (await moves(page)).length).toBe(1); // White's first move
    await expect(page.getByTestId("endgame-moves")).toHaveText("0 / 20");
  });
});

test.describe("learn: World Championship games", () => {
  test("opens a game, steps through it, and opens it in Analysis", async ({ page }) => {
    await openLearn(page);
    await page.getByRole("tab", { name: "World Championships" }).click();
    await page.getByRole("button", { name: "1886 · Steinitz – Zukertort" }).click();
    await page.getByRole("button", { name: "Game 1: Zukertort – Steinitz, 0-1" }).click();
    await expect(page.getByTestId("wcc-game")).toHaveText("Zukertort – Steinitz · 0-1");
    expect((await moves(page)).slice(0, 4)).toEqual(["d4", "d5", "c4", "c6"]);

    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(page.locator('[aria-label="Moves"] [data-current]')).toHaveText("d5");
    await page.getByRole("button", { name: "Open in Analysis" }).click();
    await expect(page.getByRole("heading", { name: "Analysis" })).toBeVisible();
    await expect(page.locator('[aria-label="Moves"] [data-current]')).toHaveText("d5");
    await page.keyboard.press("End");
    await expect(page.locator('[aria-label="Moves"] [data-current]')).toHaveText("Bf4"); // 46...Bf4, 0-1
  });
});
