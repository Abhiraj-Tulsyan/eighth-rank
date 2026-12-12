/**
 * Create your own puzzle in the real app: the real webview, the real
 * Stockfish marking the solution, and the real database (the puzzle is
 * checked by the rules in Rust when it is saved, and is still there after a
 * restart). Each test launches its own app on a new, empty data folder.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type App, clickButton, clickSquares, closeApp, launchApp, restartApp, text } from "./driver";

let app: App;

beforeEach(async () => {
  app = await launchApp(); // a new app on a new, empty data folder
});

afterEach(async () => {
  await closeApp(app);
});

/** Opens Puzzles → Made by you. */
async function openMadeByYou(): Promise<void> {
  await (await app.$('//nav[@aria-label="Main"]//a[normalize-space(.)="Puzzles"]')).click();
  const tab = await app.$('//*[@role="tab"][normalize-space(.)="Made by you"]');
  await tab.waitForClickable({ timeout: 10_000 });
  await tab.click();
  await app.waitUntil(async () => (await tab.getAttribute("aria-selected")) === "true", {
    timeout: 5_000,
    timeoutMsg: "Made by you did not open",
  });
}

/** Picks a piece in the palette ("White king"), then clicks these squares to put it there. */
async function put(piece: string, ...squares: string[]): Promise<void> {
  const button = await app.$(`button[aria-label="${piece}"]`);
  await button.waitForClickable({ timeout: 5_000 });
  await button.click();
  await app.waitUntil(async () => (await button.getAttribute("aria-pressed")) === "true", {
    timeout: 5_000,
    timeoutMsg: `${piece} was not picked`,
  });
  await clickSquares(app, ...squares);
}

const boardFen = () =>
  app.execute(() => document.querySelector('[data-testid="board"]')?.getAttribute("data-fen") ?? "");

describe("create your own puzzle", () => {
  it("set up with the palette, solved with the real Stockfish's marks, saved, tried, and kept after a restart", async () => {
    await openMadeByYou();
    await clickButton(app, "New puzzle");
    await (await app.$('[data-testid="editor-problems"]')).waitForDisplayed({ timeout: 10_000 });

    // White: king g1, rook a1; Black: king h8, pawns g7 and h7. White mates with 1.Ra8#.
    await put("White king", "g1");
    await put("White rook", "a1");
    await put("Black king", "h8");
    await put("Black pawn", "g7", "h7");
    await app.waitUntil(async () => (await boardFen()) === "7k/6pp/8/8/8/8/8/R5K1", {
      timeout: 5_000,
      timeoutMsg: "the pieces were not all put on the board",
    });
    await (await app.$('[data-testid="editor-ready"]')).waitForDisplayed({ timeout: 5_000 });
    expect(await text(app, '[data-testid="editor-fen"]')).toBe("7k/6pp/8/8/8/8/8/R5K1 w - - 0 1");
    await clickButton(app, "Next: play the solution");

    // The real Stockfish searches the position: its lines show.
    await app.waitUntil(async () => (await text(app, '[data-testid="engine-line"]')).includes("Ra8#"), {
      timeout: 20_000,
      timeoutMsg: "Stockfish did not find the mate",
    });
    await clickSquares(app, "a1", "a8");
    await app.waitUntil(
      async () => (await text(app, '[data-testid="solution-moves"]')).startsWith("1.Ra8#"),
      {
        timeout: 5_000,
        timeoutMsg: "1.Ra8# was not recorded",
      },
    );
    // Mating is the best a move can do (and Stockfish's own first choice).
    await app.waitUntil(
      async () =>
        (await app.execute(
          () => document.querySelector('[data-testid="move-quality"]')?.getAttribute("data-quality") ?? "",
        )) === "best",
      { timeout: 20_000, timeoutMsg: "1.Ra8# was not marked as the best move" },
    );

    const name = await app.$('input[placeholder="Mate in two on the back rank"]');
    await name.setValue("Back-rank mate");
    await clickButton(app, "Save puzzle");
    await (await app.$('[data-testid="custom-puzzle-saved"]')).waitForDisplayed({ timeout: 10_000 });
    expect(await text(app, '[data-testid="custom-puzzle-name"]')).toBe("Back-rank mate");

    // Open to try at once: the right move solves it.
    await app.waitUntil(
      async () =>
        (await text(app, '[data-testid="puzzle-feedback"]')) === "Your turn: find the best move for White.",
      { timeout: 5_000 },
    );
    await clickSquares(app, "a1", "a8");
    await app.waitUntil(async () => (await text(app, '[data-testid="puzzle-feedback"]')) === "Solved!", {
      timeout: 5_000,
      timeoutMsg: "the puzzle was not solved",
    });
    // Back to the list: it is there.
    await clickButton(app, "Your puzzles");
    await app.waitUntil(
      async () => (await text(app, '[data-testid="custom-puzzle-row"]')).includes("Back-rank mate"),
      { timeout: 5_000, timeoutMsg: "the puzzle is not listed" },
    );

    // Kept in the real database.
    app = await restartApp(app);
    await openMadeByYou();
    await app.waitUntil(
      async () => (await text(app, '[data-testid="custom-puzzle-row"]')).includes("Back-rank mate"),
      {
        timeout: 10_000,
        timeoutMsg: "the puzzle is not kept after a restart",
      },
    );
    expect(await text(app, '[data-testid="custom-puzzle-row"]')).toContain("White to play · 1 move");
  });
});
