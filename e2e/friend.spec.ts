// Two people on this computer: the start dialog, the clocks, the end of the game and Games.
// Time is the browser's fake clock (page.clock): it runs on its own like real time, and a
// test jumps it forward instead of waiting.
import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./fixtures";
import { clickMove, expectMoves, moves, openApp, playMoves } from "./helpers";

const soundKinds = (page: Page) =>
  page.evaluate(() => (window.__eighthRankE2e?.soundsPlayed() ?? []).map((s) => s.kind));
const clock = (page: Page, side: "white" | "black") => page.getByTestId(`clock-${side}`);
const time = (page: Page, side: "white" | "black") => clock(page, side).getByRole("timer");

/**
 * Stops the fake clock (it ran like real time until now): from here on time moves only when
 * the test moves it, so every clock shows exactly what the rules say.
 */
async function stopTime(page: Page): Promise<void> {
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(now + 1000);
}

/**
 * Plays moves while time stands still: chessground reports a move 1 ms after the click, so
 * each move takes exactly 1 ms of the mover's time.
 */
async function playTimed(page: Page, list: readonly (readonly [string, string])[]): Promise<void> {
  for (const [from, to] of list) {
    const before = (await moves(page)).length;
    await clickMove(page, from, to);
    await page.clock.runFor(1);
    await expect.poll(async () => (await moves(page)).length).toBe(before + 1);
  }
}

/** Elements reaching outside `root` sideways, or cut off inside it (empty when everything fits). */
async function overflowIn(root: Locator): Promise<string[]> {
  return root.evaluate((panel) => {
    const box = panel.getBoundingClientRect();
    const out: string[] = [];
    for (const el of [panel, ...panel.querySelectorAll<HTMLElement>("*")]) {
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || style.visibility === "hidden" || style.opacity === "0") continue;
      // Not content: a scroll bar, the board's own layers, a switch's track (its thumb slides inside).
      if (el.closest(".mantine-ScrollArea-scrollbar, cg-container, .mantine-Switch-track")) continue;
      const name = `${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} "${el.textContent?.slice(0, 30)}"`;
      if (r.right > box.right + 0.5 || r.left < box.left - 0.5)
        out.push(`${name} spans ${r.left}–${r.right}`);
      if (style.overflowX !== "visible" && el.scrollWidth > el.clientWidth + 1)
        out.push(`${name} is cut off`);
    }
    return out;
  });
}

/** Opens the dialog and starts a game: a preset ("5+3"), a custom [minutes, seconds] or "No clock". */
async function startFriendGame(
  page: Page,
  control: string | readonly [number, number],
  turnBoard = false,
): Promise<void> {
  if ((await page.getByRole("button", { name: "Play a friend here" }).count()) === 0) {
    await page.getByRole("button", { name: "New game" }).click();
  }
  await page.getByRole("button", { name: "Play a friend here" }).click();
  const dialog = page.getByRole("dialog", { name: "Play a friend here" });
  if (typeof control === "string") {
    await dialog.getByRole("radio", { name: new RegExp(`^${control.replace("+", "\\+")}`) }).click();
  } else {
    await dialog.getByRole("radio", { name: /^Custom/ }).click();
    await dialog.getByRole("textbox", { name: "Minutes" }).fill(String(control[0]));
    await dialog.getByRole("textbox", { name: "Seconds per move" }).fill(String(control[1]));
  }
  const turn = dialog.getByRole("switch", { name: /^Turn the board for each player/ });
  if ((await turn.isChecked()) !== turnBoard) await turn.click({ force: true }); // Mantine hides the real input
  // The click must really have set it (a click during the dialog's opening animation can miss).
  await expect(turn).toBeChecked({ checked: turnBoard });
  await dialog.getByRole("button", { name: "Start game" }).click();
  await expect(dialog).toBeHidden();
}

test.describe("two people on this computer", () => {
  test("a short custom game: the clocks start after White's first move, switch with each move and add the increment", async ({
    page,
  }) => {
    await page.clock.install();
    await openApp(page);
    await startFriendGame(page, [1, 2]);
    await expect(page.getByTestId("players")).toHaveText(/^White\s*vs\s*Black\s*1\+2$/);
    await expect(time(page, "white")).toHaveText("1:00");
    await expect(time(page, "black")).toHaveText("1:00");
    await expect(page.getByTestId("game-status")).toContainText("The clocks start after White's first move.");
    await stopTime(page);
    // White thinks about the first move as long as they like.
    await page.clock.fastForward(20_000);
    await expect(time(page, "white")).toHaveText("1:00");
    await expect(clock(page, "white")).toHaveAttribute("data-to-move", "true");

    await playTimed(page, [["e2", "e4"]]);
    await expect(time(page, "white")).toHaveText("1:02"); // +2 s for the move
    await expect(clock(page, "black")).toHaveAttribute("data-running", "true");
    await expect(clock(page, "white")).not.toHaveAttribute("data-running");
    await page.clock.fastForward(3_000);
    await expect(time(page, "black")).toHaveText("0:57");
    await expect(time(page, "white")).toHaveText("1:02");
    await page.clock.fastForward(1_998); // 4.999 s spent with the move: 55.001 s left
    await expect(time(page, "black")).toHaveText("0:55");
    await playTimed(page, [["e7", "e5"]]);
    await expect(time(page, "black")).toHaveText("0:57"); // 55 + 2
    await expect(clock(page, "white")).toHaveAttribute("data-running", "true");
    await expect(page.getByTestId("game-status")).toHaveText("White to move");
    // The board stays as it is: turning it is a choice in the dialog.
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "white");
    // White's clock is the one under the board, Black's above it.
    await expect(page.getByTestId("board-below")).toContainText("White");
    await expect(page.getByTestId("board-above")).toContainText("Black");
    // No engine helps: no eval bar, no hint, no take-back.
    await expect(page.getByTestId("eval-bar")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Hint" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Take back" })).toHaveCount(0);
  });

  test("the flag falls: lost on time with the game-over sound, saved in Games and opened in Analysis", async ({
    page,
  }) => {
    await page.clock.install();
    await openApp(page);
    await startFriendGame(page, [1, 0]);
    await stopTime(page);
    await playTimed(page, [
      ["e2", "e4"],
      ["e7", "e5"],
    ]);
    await expect(clock(page, "white")).toHaveAttribute("data-running", "true");
    await page.clock.fastForward(54_999); // 55 s with the move: 5 s left
    await expect(time(page, "white")).toHaveText("0:05.0"); // tenths under ten seconds
    await expect(clock(page, "white")).toHaveAttribute("data-low", "true");
    await page.clock.fastForward(4_950);
    await expect(time(page, "white")).toHaveText("0:00.0"); // 51 ms left: not out yet
    await expect(page.getByTestId("game-over")).toHaveCount(0);
    await page.clock.fastForward(100);
    await page.clock.resume(); // time runs again (the game-over sound waits for a timer)
    const card = page.getByTestId("game-over");
    await expect(card.getByRole("heading")).toHaveText("Black wins");
    await expect(card).toContainText("White ran out of time · 0-1");
    await expect(time(page, "white")).toHaveText("0:00.0");
    await expect(page.getByTestId("game-status")).toContainText("White ran out of time — Black wins (0-1)");
    await expect.poll(() => soundKinds(page)).toEqual(["move", "move", "gameOver"]);
    await card.getByRole("button", { name: "Close" }).click();
    await expect(time(page, "black")).toHaveText("0:59"); // 1 ms spent on 1...e5

    await page.getByRole("navigation", { name: "Main" }).getByText("Games").click();
    const row = page.getByRole("table", { name: "Saved games" }).getByRole("row").nth(1);
    await expect(row).toContainText("White");
    await expect(row).toContainText("Black");
    await expect(row).toContainText("0-1");
    await expect(row.getByRole("cell").nth(3)).toHaveAttribute("title", "White ran out of time — Black wins");
    await row.getByRole("button", { name: /Analyse the game/ }).click();
    await expect(page.getByRole("heading", { name: "Analysis" })).toBeVisible();
    await expect(page.locator('[aria-label="Moves"]')).toContainText("e4");
    await expect(page.locator('[aria-label="Moves"]')).toContainText("e5");

    // Opened again from Games: over, on time, with the clocks as they ended.
    await page.getByRole("navigation", { name: "Main" }).getByText("Games").click();
    await page.getByRole("table", { name: "Saved games" }).getByRole("button", { name: "Open" }).click();
    await expectMoves(page, ["e4", "e5"]);
    await expect(page.getByTestId("game-status")).toContainText("White ran out of time — Black wins (0-1)");
    // The clock after each move was saved (to the tenth); White's ran out.
    await expect(time(page, "black")).toHaveText("0:59");
    await expect(time(page, "white")).toHaveText("0:00.0");
  });

  test("running out against a lone king is a draw: the opponent cannot checkmate (FIDE 6.9)", async ({
    page,
  }) => {
    await page.clock.install();
    await openApp(page);
    // White: king and queen; Black: a lone king.
    await page.evaluate(() =>
      window.__eighthRankE2e?.startFriendGameFrom("4k3/8/8/8/8/8/8/3QK3 w - - 0 1", 1, 0),
    );
    await stopTime(page);
    await playTimed(page, [
      ["d1", "d2"],
      ["e8", "f7"],
    ]);
    await page.clock.fastForward(60_000);
    await page.clock.resume();
    const card = page.getByTestId("game-over");
    await expect(card.getByRole("heading")).toHaveText("Draw");
    await expect(card).toContainText("White out of time; Black cannot checkmate · ½-½");
    await expect(page.getByTestId("game-status")).toContainText(
      "White ran out of time, but Black cannot checkmate — draw (1/2-1/2)",
    );
    expect(await overflowIn(page.getByTestId("play-panel")), "the longest result").toEqual([]);
  });

  test("a draw offer is declined, then accepted; Play again; either side resigns from the menu", async ({
    page,
  }) => {
    await openApp(page);
    await startFriendGame(page, "5+3");
    await expect(page.getByTestId("players")).toContainText("5+3");
    await expect(time(page, "white")).toHaveText("5:00");
    await playMoves(page, [["e2", "e4"]]);

    // Black offers; White declines.
    await page.getByRole("button", { name: "Offer draw" }).click();
    const offer = page.getByTestId("draw-offer");
    await expect(offer).toContainText("Black offers a draw.");
    await offer.getByRole("button", { name: "Decline" }).click();
    await expect(offer).toHaveCount(0);
    // Black offers again and moves: the offer stands for White, who accepts.
    await page.getByRole("button", { name: "Offer draw" }).click();
    await playMoves(page, [["e7", "e5"]]);
    await expect(offer).toContainText("Black offers a draw.");
    await offer.getByRole("button", { name: "Accept draw" }).click();
    const card = page.getByTestId("game-over");
    await expect(card.getByRole("heading")).toHaveText("Draw");
    await expect(card).toContainText("Draw agreed · ½-½");
    await expect.poll(() => soundKinds(page)).toEqual(["move", "move", "gameOver"]);

    // The same time control again.
    await card.getByRole("button", { name: "Play again" }).click();
    await expect(card).toHaveCount(0);
    await expect(page.getByText("No moves yet")).toBeVisible();
    await expect(time(page, "black")).toHaveText("5:00");
    await playMoves(page, [["d2", "d4"]]);
    // Black's move, and White resigns.
    await page.getByRole("button", { name: "Resign" }).click();
    await page.getByRole("menuitem", { name: "White resigns" }).click();
    await expect(card.getByRole("heading")).toHaveText("Black wins");
    await expect(card).toContainText("White resigned · 0-1");
    await expect(page.getByRole("button", { name: "Resign" })).toBeDisabled();
  });

  test("with 'turn the board' the player to move sees it from their side; no clock shows no clocks", async ({
    page,
  }) => {
    await openApp(page);
    await startFriendGame(page, "No clock", true);
    await expect(page.getByTestId("players")).toContainText("No clock");
    await expect(page.getByRole("timer")).toHaveCount(0);
    await playMoves(page, [["e2", "e4"]]);
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await playMoves(page, [["e7", "e5"]]);
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "white");
    await playMoves(page, [["g1", "f3"]]);
    await expectMoves(page, ["e4", "e5", "Nf3"]);
    // With a clock, the clocks turn with the board: the player to move's is underneath.
    await startFriendGame(page, "3+2", true);
    await playMoves(page, [["e2", "e4"]]);
    await expect(page.getByTestId("board-below")).toContainText("Black");
    await expect(page.getByTestId("board-above")).toContainText("White");
  });

  for (const [width, height, fontScale] of [
    [1280, 800, 1],
    [900, 600, 1], // the app's smallest window
    [1280, 800, 1.3], // a wider system font, or larger text
  ] as const) {
    test(`nothing overflows at ${width}×${height}, text ×${fontScale}: the dialog, the clocks and the panel`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript((scale) => {
        document.addEventListener("DOMContentLoaded", () => {
          document.documentElement.style.fontSize = `${16 * scale}px`;
        });
      }, fontScale);
      await openApp(page);
      await page.getByRole("button", { name: "Play a friend here" }).click();
      const dialog = page.getByRole("dialog", { name: "Play a friend here" });
      await dialog.getByRole("radio", { name: /^Custom/ }).click();
      await expect(dialog.getByRole("textbox", { name: "Minutes" })).toBeVisible();
      expect(await overflowIn(dialog), "the start dialog").toEqual([]);
      // Everything in it can be seen without scrolling, Start game included.
      await expect(dialog.getByRole("button", { name: "Start game" })).toBeInViewport({ ratio: 1 });
      expect(await dialog.evaluate((el) => el.scrollHeight <= el.clientHeight + 1), "no scrolling").toBe(
        true,
      );
      const content = await dialog.boundingBox();
      expect((content?.y ?? 0) + (content?.height ?? 0), "the dialog fits the window").toBeLessThanOrEqual(
        height,
      );
      await dialog.getByRole("textbox", { name: "Minutes" }).fill("180");
      await dialog.getByRole("textbox", { name: "Seconds per move" }).fill("60");
      await dialog.getByRole("button", { name: "Start game" }).click();
      await expect(dialog).toBeHidden();
      // The longest clock (3:00:00 and more) and the time control fit.
      await playMoves(page, [["e2", "e4"]]);
      await expect(time(page, "white")).toHaveText("3:01:00");
      await page.getByRole("button", { name: "Offer draw" }).click();
      await expect(page.getByTestId("draw-offer")).toBeVisible();
      for (const side of ["above", "below"] as const) {
        const bar = page.getByTestId(`board-${side}`);
        expect(await overflowIn(bar), `the clock ${side} the board`).toEqual([]);
        // The time is whole: not cut at the top or bottom of its bar.
        const [barBox, timeBox] = await Promise.all([
          bar.boundingBox(),
          bar.getByRole("timer").boundingBox(),
        ]);
        if (!barBox || !timeBox) throw new Error("no clock");
        expect(timeBox.y).toBeGreaterThanOrEqual(barBox.y - 0.5);
        expect(timeBox.y + timeBox.height).toBeLessThanOrEqual(barBox.y + barBox.height + 0.5);
        const fits = await bar.getByRole("timer").evaluate((el) => el.scrollHeight <= el.clientHeight + 1);
        expect(fits, `the time ${side} the board fits its box`).toBe(true);
      }
      expect(await overflowIn(page.getByTestId("play-panel")), "the panel with a draw offered").toEqual([]);
      // Board, clocks and buttons are all in the window, one under the other.
      const above = await page.getByTestId("board-above").boundingBox();
      const board = await page.getByTestId("board").boundingBox();
      const below = await page.getByTestId("board-below").boundingBox();
      const footer = await page.getByTestId("board-footer").boundingBox();
      if (!above || !board || !below || !footer) throw new Error("the board column is not visible");
      expect(above.y).toBeGreaterThanOrEqual(0);
      expect(above.y + above.height).toBeLessThanOrEqual(board.y);
      expect(board.y + board.height).toBeLessThanOrEqual(below.y);
      expect(below.y + below.height).toBeLessThanOrEqual(footer.y);
      expect(footer.y + footer.height).toBeLessThanOrEqual(height);
      expect(above.width).toBeCloseTo(board.width, 0);
      // The end of the game too.
      await page.getByTestId("draw-offer").getByRole("button", { name: "Accept draw" }).click();
      await expect(page.getByTestId("game-over")).toBeVisible();
      expect(await overflowIn(page.getByTestId("play-panel")), "the panel after the game").toEqual([]);
    });
  }
});

test("Continue on the game that is on the board gives its player no time back", async ({ page }) => {
  await page.clock.install();
  await openApp(page);
  await startFriendGame(page, [5, 0]);
  await stopTime(page);
  await playTimed(page, [["e2", "e4"]]);
  await page.clock.fastForward(295_000);
  await expect(time(page, "black")).toHaveText("0:05.0");
  await page.getByRole("navigation", { name: "Main" }).getByText("Games").click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(clock(page, "black")).toHaveAttribute("data-running", "true");
  await page.clock.fastForward(5_000);
  await expect(page.getByTestId("game-status")).toContainText("Black ran out of time");
});
