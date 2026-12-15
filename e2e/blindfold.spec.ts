import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";
import { answerNameQuestion, expectMoves, moves, openApp } from "./helpers";

const spoken = (page: Page) => page.evaluate(() => window.__eighthRankE2e?.spoken() ?? []);
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
/** A game against the computer, you as White (blindfold is offered only in a game). */
const playTheComputer = (page: Page, fen = START) =>
  page.evaluate((f) => window.__eighthRankE2e?.startComputerGameFrom(f, "white"), fen);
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

  test("the blindfold button sits at the board's bottom-right corner, at any window size", async ({
    page,
  }) => {
    await openApp(page);
    // Not on the free board: blindfold comes with a game.
    await expect(page.getByTestId("board")).toBeVisible();
    await expect(page.getByRole("button", { name: "Blindfold" })).toHaveCount(0);
    await playTheComputer(page);
    for (const size of [
      { width: 1280, height: 800 }, // the board fills the height
      { width: 1900, height: 900 }, // wide: room on both sides of the board
      { width: 1100, height: 1000 }, // tall: room above and below
    ]) {
      await page.setViewportSize(size);
      const box = async (name: string) => {
        const found = await page.getByRole("button", { name, exact: true }).boundingBox();
        if (!found) throw new Error(`${name} is not on screen`);
        return found;
      };
      const board = await page.getByTestId("board").boundingBox();
      if (!board) throw new Error("no board");
      const eye = await box("Blindfold");
      const label = `${size.width}×${size.height}`;
      // Flush with the board's right edge, just under it.
      expect(Math.abs(eye.x + eye.width - (board.x + board.width)), label).toBeLessThan(1.5);
      expect(eye.y, label).toBeGreaterThan(board.y + board.height);
      expect(eye.y - (board.y + board.height), label).toBeLessThan(16);
      // Moving through the game and flipping stay centred under the board, on the same row.
      const first = await box("First move");
      const flip = await box("Flip board");
      expect(Math.abs((first.x + flip.x + flip.width) / 2 - (board.x + board.width / 2)), label).toBeLessThan(
        1.5,
      );
      expect(Math.abs(first.y - eye.y), label).toBeLessThan(1);
      expect(flip.x + flip.width, label).toBeLessThan(eye.x); // never overlapping
    }
  });

  test("a misheard word is read right, and a wrong square is never guessed", async ({ page }) => {
    await openApp(page);
    await playTheComputer(page);
    await page.getByRole("button", { name: "Blindfold" }).click();
    const box = page.getByRole("textbox", { name: "Your move" });
    await box.fill("pawn e four");
    await box.press("Enter");
    // The fake engine answers 1...a5 at once.
    await expect(announcement(page)).toHaveText("a5");
    await expect(page.getByTestId("blindfold-mover")).toHaveText("Stockfish 19 played");
    await box.fill("night f three"); // "knight", as speech models write it
    await box.press("Enter");
    await expectMoves(page, ["e4", "a5", "Nf3", "a4"]);
    await expect.poll(() => spoken(page)).toEqual(["a 5", "a 4"]); // only the computer's moves
    await box.fill("king e five");
    await box.press("Enter");
    // One letter from Ke2, the king's only move, but another square: offered, not played.
    await expect(page.getByTestId("blindfold-feedback")).toHaveText(
      '"king e five" is not a legal move here. Did you mean Ke2?',
    );
    await expectMoves(page, ["e4", "a5", "Nf3", "a4"]);
  });

  test("voice setup once in Settings, then blindfold checks the room and a spoken move is played", async ({
    page,
  }) => {
    await openApp(page);
    await playTheComputer(page);
    await page.getByRole("button", { name: "Blindfold" }).click();
    // Not set up yet: the panel sends the player to the setup.
    await page.getByRole("button", { name: "Set up voice" }).click();
    const setup = page.getByTestId("voice-setup");
    await expect(page.getByRole("heading", { name: "Voice setup" })).toBeVisible();
    await setup.getByRole("button", { name: "Set up voice", exact: true }).click();
    await expect(setup).toContainText("Voice: Kokoro 82M");
    await setup.getByRole("button", { name: "Download", exact: true }).click();
    await expect(setup.getByTestId("voice-devices")).toContainText("Microphone: Test microphone");
    await setup.getByRole("button", { name: "Check the room", exact: true }).click();
    await expect(setup.getByTestId("room-result")).toContainText("Room: some noise.");
    for (const check of await setup.getByTestId("say-move-check").all()) {
      const target = ((await check.getByTestId("say-move-target").textContent()) ?? "").slice(1, -1);
      await page.evaluate((phrase) => window.__eighthRankE2e?.hear(phrase), target);
      await check.getByRole("button", { name: "Start", exact: true }).click();
      await expect(check.getByTestId("say-move-result")).toContainText(": right.");
    }
    await setup.getByRole("button", { name: "Next", exact: true }).last().click();
    await setup.getByRole("button", { name: "Play", exact: true }).click();
    await expect.poll(() => spoken(page)).toEqual(["knight takes e 5, check"]);
    await setup.getByRole("button", { name: "Finish", exact: true }).click();
    await expect(setup).toContainText("Voice is set up");

    // Back to the game: the room is checked as blindfold starts, then I listens.
    await page.getByRole("navigation", { name: "Main" }).getByText("Play").click();
    await expect(page.getByTestId("blindfold-feedback")).toHaveText("Ready. Press I and say your move.");
    await page.evaluate(() => window.__eighthRankE2e?.hear("e four", "knight f three"));
    const box = page.getByRole("textbox", { name: "Your move" });
    await box.focus();
    await page.keyboard.press("i"); // the box is empty, so I listens instead of typing
    await expectMoves(page, ["e4", "a5"]);
    await expect(page.getByTestId("blindfold-heard")).toHaveText("Heard: “e four”");
    await page.getByRole("button", { name: "Speak your move" }).click();
    await expectMoves(page, ["e4", "a5", "Nf3", "a4"]);
    await expect(page.getByTestId("blindfold-heard")).toHaveText("Heard: “knight f three”");
  });

  test("first start: the one-time voice download is offered; downloaded, it leads to the microphone check", async ({
    page,
  }) => {
    await openApp(page, "/?firstrun=1");
    await answerNameQuestion(page);
    const offer = page.getByTestId("voice-offer");
    await expect(offer).toContainText("downloaded once (241 MB)"); // the fake pack: 148 + 93 MB
    await expect(offer).toContainText("Cohere Transcribe 2.0 Nano");
    await expect(offer).toContainText("Kokoro 82M");
    await offer.getByRole("button", { name: "Download now" }).click();
    await expect(offer).toContainText("Downloaded. One last step: check your microphone once.");
    await offer.getByRole("button", { name: "Check the microphone" }).click();
    await expect(offer).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Voice setup" })).toBeVisible();
    // The setup goes straight to the microphone: the pack is already there.
    const setup = page.getByTestId("voice-setup");
    await setup.getByRole("button", { name: "Set up voice", exact: true }).click();
    await expect(setup.getByRole("button", { name: "Check the room", exact: true })).toBeVisible();
    await expect(setup.getByRole("button", { name: "Download", exact: true })).toHaveCount(0);
  });

  test("first start: 'Not now' closes the offer, and the app works without the voice pack", async ({
    page,
  }) => {
    await openApp(page, "/?firstrun=1");
    await answerNameQuestion(page);
    const offer = page.getByTestId("voice-offer");
    await offer.getByRole("button", { name: "Not now" }).click();
    await expect(offer).toHaveCount(0);
    await page.getByRole("navigation", { name: "Main" }).getByText("Puzzles").click();
    await page.getByRole("navigation", { name: "Main" }).getByText("Play").click();
    await expect(offer).toHaveCount(0); // asked once
    await expect(page.getByRole("button", { name: "Play the computer" })).toBeVisible();
  });

  test("a move heard clearly but not legal is said back and offered, and only 'yes' plays the offer", async ({
    page,
  }) => {
    // The owner's game (2026-12-11): 1.f3 e5 2.e4 d5 3.Nc3 dxe4, then "knight
    // takes e five". The knight can take on e4, not e5.
    await openApp(page, "/?voice=ready");
    await playTheComputer(page, "rnbqkbnr/ppp2ppp/8/4p3/4p3/2N2P2/PPPP2PP/R1BQKBNR w KQkq - 0 4");
    await page.getByRole("button", { name: "Blindfold" }).click();
    await expect(page.getByTestId("blindfold-feedback")).toHaveText("Ready. Press I and say your move.");

    await page.evaluate(() => window.__eighthRankE2e?.hear("Knight takes e five.", "yes"));
    const speakButton = page.getByRole("button", { name: "Speak your move" });
    await speakButton.click();
    await expect(page.getByTestId("blindfold-feedback")).toHaveText(
      "Knight takes e5 is not a legal move here. Did you mean knight takes e4?",
    );
    await expect
      .poll(() => spoken(page))
      .toContain("Knight takes e 5 is not a legal move here. Did you mean knight takes e 4?");
    await expectMoves(page, []);
    await speakButton.click();
    // "yes": knight takes e4 is played (and the fake engine answers).
    await expect.poll(async () => (await moves(page))[0]).toBe("Nxe4");
  });
});
