import { expect, type Page } from "@playwright/test";

/** Centre of a square on screen, honouring the board's orientation. */
async function squareCenter(page: Page, square: string): Promise<{ x: number; y: number }> {
  const board = page.getByTestId("board");
  const box = await board.boundingBox();
  if (!box) throw new Error("board is not visible");
  const flipped = (await board.getAttribute("data-orientation")) === "black";
  const file = square.charCodeAt(0) - "a".charCodeAt(0);
  const rank = Number(square[1]) - 1;
  const col = flipped ? 7 - file : file;
  const row = flipped ? rank : 7 - rank;
  const size = box.width / 8;
  return { x: box.x + (col + 0.5) * size, y: box.y + (row + 0.5) * size };
}

/** Clicks one square (an empty one too), honouring the board's orientation. */
export async function clickSquare(page: Page, square: string): Promise<void> {
  const { x, y } = await squareCenter(page, square);
  await page.mouse.click(x, y);
}

/** Moves by clicking the piece, then its destination. */
export async function clickMove(page: Page, from: string, to: string): Promise<void> {
  for (const square of [from, to]) {
    const { x, y } = await squareCenter(page, square);
    await page.mouse.click(x, y);
  }
}

/**
 * Plays moves like a person: after each one, waits until the app has recorded
 * it. (chessground reports a move about 1 ms after the mouse is released; a
 * test robot clicking faster than that would lose the next click, a human
 * cannot.)
 */
export async function playMoves(page: Page, list: readonly (readonly [string, string])[]): Promise<void> {
  for (const [from, to] of list) {
    const before = (await moves(page)).length;
    await clickMove(page, from, to);
    await expect.poll(async () => (await moves(page)).length).toBe(before + 1);
  }
}

/** Moves by dragging the piece. */
export async function dragMove(page: Page, from: string, to: string): Promise<void> {
  const a = await squareCenter(page, from);
  const b = await squareCenter(page, to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
}

/** The moves currently shown in the move list, in order. */
export async function moves(page: Page): Promise<string[]> {
  const list = page.getByRole("list", { name: "Moves" });
  if ((await list.count()) === 0) return [];
  return list.locator("[data-ply]").allTextContents();
}

export async function expectMoves(page: Page, expected: string[]): Promise<void> {
  await expect.poll(() => moves(page)).toEqual(expected);
}

/** Opens the app and waits until the engine handshake has finished. */
export async function openApp(page: Page, path = "/"): Promise<void> {
  await page.goto(path);
  await expect(page.getByTestId("engine-status")).toHaveText("Stockfish 19 ready");
}

/** Test hook (e2e build only): start from a FEN position. */
export async function setPosition(page: Page, fen: string): Promise<void> {
  await page.evaluate(
    (f) => (window as unknown as { __eighthRankE2e: { setFen(f: string): void } }).__eighthRankE2e.setFen(f),
    fen,
  );
}
