import { expect, type Locator, test } from "@playwright/test";
import { unreachableUnderNotice } from "../helpers";
import { open } from "./phone";

const box = async (part: Locator) => {
  const found = await part.boundingBox();
  if (!found) throw new Error("not on the screen");
  return found;
};

/** A notice never lies over the board, whose clock runs while it shows, nor over a message being written. */
for (const [width, height] of [
  [360, 640],
  [320, 568],
  [712, 360],
] as const)
  test(`a session's notices leave the board and the message box to see at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await open(page, [], "./?class=both");
    await page.getByRole("button", { name: "Sessions" }).click();
    await page.getByTestId("session-code-input").fill("7KQ2M9XA3FD8");
    await page.getByTestId("session-join").click();
    const clear = async (message: string, part = page.getByTestId("board")) => {
      const notice = page.getByRole("alert").filter({ hasText: message });
      await expect(notice).toBeInViewport({ ratio: 1 });
      // It has come to rest where it stays.
      await expect.poll(() => notice.evaluate((el) => el.getAnimations().length)).toBe(0);
      const [note, seen] = [await box(notice), await box(part)];
      const apart =
        note.y >= seen.y + seen.height ||
        note.y + note.height <= seen.y ||
        note.x >= seen.x + seen.width ||
        note.x + note.width <= seen.x;
      expect(apart, JSON.stringify({ note, seen })).toBe(true);
    };
    const puzzle = (round: number) =>
      page.evaluate(
        (number) =>
          window.__eighthRankE2e?.sessionPuzzle({
            round: number,
            data: {
              kind: "start",
              fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
              goal: 0,
              total: 1,
              remaining: 60000,
              allowed: true,
              active: true,
              closed: false,
            },
          }),
        round,
      );
    await clear("You can now play both colours.");
    await puzzle(1);
    await clear("New puzzle. Find the best move. Hints are available below your board.");
    await expect(page.getByTestId("round-hint")).toBeInViewport({ ratio: 1 });
    // The notice is still there, and what it lies over can be pressed.
    expect(await unreachableUnderNotice(page, ["chat-open-group"])).toEqual([]);
    await page.getByTestId("chat-open-group").click();
    await expect(page.getByRole("dialog", { name: "Group chat" })).toHaveCSS("opacity", "1");
    await puzzle(2);
    await clear("New puzzle. Find the best move.", page.getByPlaceholder("Message the group"));
  });
