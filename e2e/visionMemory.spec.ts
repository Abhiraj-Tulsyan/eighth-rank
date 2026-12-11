/**
 * Board vision → Remember a position and Moves in your head, in a real
 * browser. The test plays as a person would: it reads the position off the
 * board while it is shown, and works out each answer from the moves on the
 * screen with chessops (the rules of chess), not from the app's own code.
 */
import type { Page } from "@playwright/test";
import { attacks } from "chessops/attacks";
import { Chess } from "chessops/chess";
import { makeFen, parseFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import type { Role } from "chessops/types";
import { makeSquare, parseSquare } from "chessops/util";
import { expect, test } from "./fixtures";
import { clickSquare, controlSizes, openApp, openLearnSection, panelOverflow } from "./helpers";

async function openDrill(page: Page, title: string) {
  await openApp(page);
  await openLearnSection(page, "Board vision");
  await page.getByRole("list", { name: "Board vision drills" }).getByRole("button", { name: title }).click();
  await expect(page.getByTestId("vision-drill")).toHaveText(title);
}

async function choose(page: Page, group: string, label: string) {
  await page.getByRole("radiogroup", { name: group }).getByText(label, { exact: true }).click();
}

const feedback = (page: Page) => page.getByTestId("vision-feedback");
const mark = (page: Page, kind: string) => page.locator(`[data-testid="board"] [data-mark="${kind}"]`);
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The pieces on the board, by square: "white knight". */
async function boardPieces(page: Page): Promise<Record<string, string>> {
  return page
    .locator('[data-testid="board"] piece:not(.ghost):not(.fading)')
    .evaluateAll((els) =>
      Object.fromEntries(
        els.map((el) => [
          (el as HTMLElement & { cgKey: string }).cgKey,
          [...el.classList]
            .filter((c) => /^(white|black|king|queen|rook|bishop|knight|pawn)$/.test(c))
            .join(" "),
        ]),
      ),
    );
}

/**
 * Puts a piece back: picks it in the palette ("White knight"), then clicks its
 * square, and waits until the board shows it, as a person would (chessground
 * reports a click about 1 ms later; a robot picking the next piece within that
 * millisecond would put that one there instead, a person cannot).
 */
async function place(page: Page, square: string, piece: string) {
  await page.getByRole("button", { name: capital(piece), exact: true }).click();
  await clickSquare(page, square);
  await expect.poll(async () => (await boardPieces(page))[square]).toBe(piece);
}

test.describe("Board vision: Remember a position", () => {
  test("shown with a countdown and hidden by itself; put back from the palette; every square marked; five positions", async ({
    page,
  }) => {
    await openDrill(page, "Remember a position");
    await choose(page, "Shown for", "5 s");
    await choose(page, "Board seen from", "White");
    await page.getByRole("button", { name: "Start" }).click();
    await expect(page.getByTestId("vision-counter")).toHaveText("1 / 5");
    await expect(page.getByTestId("vision-prompt")).toHaveText(/^0:0[3-5]$/);
    await expect(page.getByTestId("memory-countdown")).toBeVisible();
    await expect.poll(async () => Object.keys(await boardPieces(page)).length).toBe(5);
    const real = await boardPieces(page);
    // The time runs out: the board is cleared for the pieces to be put back.
    await expect(page.getByTestId("vision-prompt")).toHaveText("0 / 5", { timeout: 8000 });
    await expect.poll(async () => Object.keys(await boardPieces(page)).length).toBe(0);

    const [missing, wrong, byKey, ...rest] = Object.entries(real);
    for (const [square, piece] of rest) await place(page, square, piece);
    // One by its key: Shift and the letter for White, the letter alone for Black (FEN letters).
    const [color, role] = (byKey as [string, string])[1].split(" ") as [string, Role];
    const letter = role === "knight" ? "n" : (role[0] as string);
    await page.keyboard.press(color === "white" ? letter.toUpperCase() : letter);
    await expect(
      page.getByRole("button", { name: capital(byKey?.[1] as string), exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await clickSquare(page, byKey?.[0] as string);
    await expect.poll(async () => (await boardPieces(page))[byKey?.[0] as string]).toBe(byKey?.[1]);
    // The wrong square gets the same type in the other colour; clicked twice: off, then on again.
    const [wrongSquare, wrongPiece] = wrong as [string, string];
    const other = wrongPiece.startsWith("white")
      ? wrongPiece.replace("white", "black")
      : wrongPiece.replace("black", "white");
    await place(page, wrongSquare, other);
    await clickSquare(page, wrongSquare);
    await expect(page.getByTestId("vision-prompt")).toHaveText("3 / 5");
    await clickSquare(page, wrongSquare);
    await expect(page.getByTestId("vision-prompt")).toHaveText("4 / 5");

    await page.keyboard.press("Enter");
    await expect(feedback(page)).toHaveAttribute("data-correct", "false");
    await expect(page.getByTestId("memory-score")).toHaveText("3 of 5 placed right");
    await expect(page.getByTestId("vision-sentence")).toContainText(
      `${wrongSquare}: a ${other} instead of a ${wrongPiece}`,
    );
    await expect(page.getByTestId("vision-sentence")).toContainText(
      `${missing?.[0]}: a ${missing?.[1]} is missing`,
    );
    await expect(mark(page, "right")).toHaveCount(3);
    await expect(mark(page, "wrong")).toHaveAttribute("data-square", wrongSquare);
    await expect(mark(page, "missed")).toHaveAttribute("data-square", missing?.[0] as string);
    await expect.poll(() => boardPieces(page)).toEqual(real); // the real position
    await choose(page, "The board shows", "Your pieces");
    await expect.poll(async () => (await boardPieces(page))[wrongSquare]).toBe(other);

    await page.keyboard.press("Enter");
    for (let i = 2; i <= 5; i++) {
      await expect(page.getByTestId("vision-counter")).toHaveText(`${i} / 5`);
      await page.getByRole("button", { name: "Hide it now" }).click();
      await expect(page.getByTestId("vision-prompt")).toHaveText("0 / 5");
      await page.getByRole("button", { name: "Check" }).click();
      await expect(mark(page, "missed")).toHaveCount(5);
      await page.keyboard.press("Enter");
    }
    await expect(page.getByTestId("vision-result-score")).toHaveText("3 / 25");
    await expect(page.getByTestId("memory-result-perfect")).toHaveText("0 / 5");
    await expect(page.getByTestId("vision-saved")).toBeVisible();
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("list", { name: "Last sessions" })).toContainText("White · 5 pieces, 5 s");
    await page.getByRole("button", { name: "Back to the drills" }).click();
    await expect(page.getByRole("button", { name: "Remember a position" })).toContainText("3/25");
  });

  test("from real games, seen from Black: a game's position; after Check it says which game", async ({
    page,
  }) => {
    await openDrill(page, "Remember a position");
    await choose(page, "Pieces", "From real games");
    await choose(page, "Board seen from", "Black");
    await page.getByRole("button", { name: "Start" }).click();
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await expect(page.getByTestId("vision-side-tag")).toHaveText("Seen from Black");
    await expect.poll(async () => Object.keys(await boardPieces(page)).length).toBeGreaterThan(2);
    const pieces = Object.values(await boardPieces(page));
    expect(pieces.filter((p) => p === "white king")).toHaveLength(1);
    expect(pieces.filter((p) => p === "black king")).toHaveLength(1);
    await page.keyboard.press("Enter"); // hide it now
    await page.keyboard.press("Enter"); // check
    await expect(page.getByTestId("memory-source")).toHaveText(
      /^From .+ – .+, \d{4}, after \d+\.(\.\.)? \S+\.$/,
    );
    await expect(mark(page, "missed")).toHaveCount(pieces.length);
  });

  test("the palette's pieces and the settings are at least 24 px each way", async ({ page }) => {
    await openDrill(page, "Remember a position");
    for (const size of await controlSizes(page, ".mantine-SegmentedControl-label")) {
      expect(size).toBeGreaterThanOrEqual(24);
    }
    await page.getByRole("button", { name: "Start" }).click();
    await page.getByRole("button", { name: "Hide it now" }).click();
    const palette = await controlSizes(page, '[aria-label="Pieces to place"] button');
    expect(palette).toHaveLength(12);
    for (const size of palette) expect(size).toBeGreaterThanOrEqual(24);
  });
});

/** The moves shown, replayed from the starting position with chessops. */
async function positionShown(page: Page): Promise<Chess> {
  const sans = await page
    .locator('[data-testid="moves-line"] [data-ply] > span:first-child')
    .allTextContents();
  const pos = Chess.default();
  for (const san of sans) {
    const move = parseSan(pos, san);
    if (!move) throw new Error(`${san} is not legal after ${makeFen(pos.toSetup())}`);
    pos.play(move);
  }
  return pos;
}

const ROLES: Record<string, Role> = {
  pawn: "pawn",
  knight: "knight",
  bishop: "bishop",
  rook: "rook",
  queen: "queen",
  king: "king",
};

/** The right choice's label, by the rules: what stands there, what attacks it, where it can go. */
async function rightLabel(page: Page): Promise<string> {
  const pos = await positionShown(page);
  const question = (await page.getByTestId("vision-words").textContent()) ?? "";
  const labels = await choiceLabels(page);
  let m = question.match(/^Which piece is on ([a-h][1-8]) now\?$/);
  if (m) {
    const piece = pos.board.get(parseSquare(m[1] as string) as number);
    return piece ? `${capital(piece.color)} ${piece.role}` : "Empty";
  }
  m = question.match(/^Is (White|Black)'s (\w+) on ([a-h][1-8]) attacked by (White|Black)\?$/);
  if (m) {
    const square = parseSquare(m[3] as string) as number;
    const piece = pos.board.get(square);
    if (piece?.color !== m[1]?.toLowerCase() || piece?.role !== ROLES[m[2] as string])
      return "It is not there any more";
    // FIDE 3.1.1: a piece attacks a square it could capture on by the way it moves.
    const by = (m[4] as string).toLowerCase();
    for (const [from, p] of pos.board) {
      if (p.color === by && attacks(p, from, pos.board.occupied).has(square)) return "Yes";
    }
    return "No";
  }
  m = question.match(/^Where (?:can|could) (White|Black)'s \w+ on ([a-h][1-8]) go/);
  if (m) {
    const setup = parseFen(makeFen(pos.toSetup())).unwrap();
    const turned = Chess.fromSetup({
      ...setup,
      turn: (m[1] as string).toLowerCase() as "white",
      epSquare: undefined,
    });
    const dests = [...turned.unwrap().dests(parseSquare(m[2] as string) as number)].map(makeSquare);
    const legal = labels.filter((l) => dests.includes(l as never));
    expect(legal, question).toHaveLength(1);
    return legal[0] as string;
  }
  throw new Error(`unknown question: ${question}`);
}

/** The choices' labels in order (their keys are 1, 2, 3). */
async function choiceLabels(page: Page): Promise<string[]> {
  const labels: string[] = [];
  for (const key of ["1", "2", "3"]) {
    const button = page.locator(`[data-testid="learn-panel"] button[aria-keyshortcuts="${key}"]`);
    labels.push(((await button.textContent()) ?? "").replace(/\d$/, "").trim());
  }
  return labels;
}

/** Answers by number key, rightly or not. */
async function answer(page: Page, right: boolean) {
  const labels = await choiceLabels(page);
  const correct = await rightLabel(page);
  const index = right ? labels.indexOf(correct) : labels.findIndex((l) => l !== correct);
  expect(index, `${correct} among ${labels.join(", ")}`).toBeGreaterThanOrEqual(0);
  await page.keyboard.press(String(index + 1));
  await expect(feedback(page)).toHaveAttribute("data-correct", String(right));
}

test.describe("Board vision: Moves in your head", () => {
  test("the moves in words with the board covered; two right answers take the level up, a miss down; the board is revealed", async ({
    page,
  }) => {
    await openDrill(page, "Moves in your head");
    await expect(page.getByTestId("moves-start-level")).toContainText("You start at level 2");
    await page.getByRole("button", { name: "Start" }).click();
    await expect(page.getByTestId("vision-cover")).toBeVisible();
    await expect(page.locator('[data-testid="board"] piece:not(.ghost)')).toHaveCount(0); // covered, not shown
    await expect(page.getByTestId("moves-level")).toHaveText("Level 2");
    await expect(page.locator('[data-testid="moves-line"] [data-ply]')).toHaveCount(2);
    await expect(page.locator('[data-testid="moves-line"]')).toContainText(/(pawn|knight) to [a-h][1-8]/);

    await answer(page, true);
    await expect(page.getByTestId("vision-cover")).toHaveCount(0);
    // The position after the moves, with the last move marked.
    const pos = await positionShown(page);
    await expect.poll(async () => Object.keys(await boardPieces(page)).length).toBe([...pos.board].length);
    await expect(page.locator('[data-testid="board"] square.last-move')).toHaveCount(2);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("vision-counter")).toHaveText("2 / 10");
    await answer(page, true);
    await expect(page.getByTestId("moves-level")).toHaveText("Level 3");
    await page.keyboard.press("Enter");
    await expect(page.locator('[data-testid="moves-line"] [data-ply]')).toHaveCount(3);

    await answer(page, false);
    await expect(page.getByTestId("moves-level")).toHaveText("Level 2");
    await expect(feedback(page)).toContainText("The answer:");
    await expect(page.getByTestId("vision-sentence")).toHaveText(/\.$/);
    await page.getByRole("button", { name: "Stop the session" }).click();
    await expect(page.getByTestId("vision-results")).toContainText("Stopped early");
    await expect(page.getByTestId("vision-result-score")).toHaveText("2 / 3");
    await expect(page.getByTestId("vision-saved")).toBeVisible();
  });

  test("ten right answers: level 7 at the end, where the next session starts", async ({ page }) => {
    await openDrill(page, "Moves in your head");
    await page.getByRole("button", { name: "Start" }).click();
    for (let i = 1; i <= 10; i++) {
      await expect(page.getByTestId("vision-counter")).toHaveText(`${i} / 10`);
      // 2, 2, 3, 3, 4, 4…: up one after every two right answers.
      await expect(page.locator('[data-testid="moves-line"] [data-ply]')).toHaveCount(
        2 + Math.floor((i - 1) / 2),
      );
      await answer(page, true);
      await page.keyboard.press("Enter");
    }
    await expect(page.getByTestId("vision-result-score")).toHaveText("10 / 10");
    await expect(page.getByTestId("moves-result-level")).toHaveText("7");
    await expect(page.getByTestId("vision-saved")).toBeVisible();
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByTestId("moves-start-level")).toContainText("You start at level 7");
    await page.getByRole("button", { name: "Start" }).click();
    await expect(page.locator('[data-testid="moves-line"] [data-ply]')).toHaveCount(7);
  });
});

for (const [width, height, fontScale] of [
  [1280, 800, 1],
  [1366, 768, 1],
  [1440, 900, 1],
  [900, 600, 1], // the app's smallest window
  [1280, 800, 1.3], // a wider system font (the desktop app uses the system's), or larger text
] as const) {
  test(`nothing in the memory drills' panel overflows its width at ${width}×${height}, text ×${fontScale}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript((scale) => {
      document.addEventListener("DOMContentLoaded", () => {
        document.documentElement.style.fontSize = `${16 * scale}px`;
      });
    }, fontScale);
    const overflowing = () => panelOverflow(page);
    await openDrill(page, "Remember a position");
    expect(await overflowing(), "the drill page").toEqual([]);
    await choose(page, "Pieces", "From real games");
    await page.getByRole("button", { name: "Start" }).click();
    await expect(page.getByTestId("memory-countdown")).toBeVisible();
    expect(await overflowing(), "the position shown").toEqual([]);
    await page.getByRole("button", { name: "Hide it now" }).click();
    expect(await overflowing(), "the palette").toEqual([]);
    await page.getByRole("button", { name: "White queen", exact: true }).click();
    await clickSquare(page, "a1");
    await page.getByRole("button", { name: "Check" }).click();
    await expect(page.getByTestId("memory-source")).toBeVisible();
    expect(await overflowing(), "a position checked").toEqual([]);
    await page.getByRole("button", { name: "Stop the session" }).click();
    await expect(page.getByTestId("vision-results")).toBeVisible();
    expect(await overflowing(), "the results").toEqual([]);
    await page.getByRole("button", { name: "Done" }).click();
    await page.getByRole("button", { name: "Back to the drills" }).click();

    await page.getByRole("button", { name: "Moves in your head" }).click();
    expect(await overflowing(), "the moves drill page").toEqual([]);
    await page.getByRole("button", { name: "Start" }).click();
    await expect(page.getByTestId("moves-line")).toBeVisible();
    expect(await overflowing(), "a question").toEqual([]);
    await page.keyboard.press("3");
    await expect(feedback(page)).toBeVisible();
    expect(await overflowing(), "an answer").toEqual([]);
    // Below the choices in a small window: brought into view.
    await expect(page.getByRole("button", { name: /^Next/ })).toBeInViewport();
    await page.getByRole("button", { name: "Stop the session" }).click();
    await expect(page.getByTestId("vision-results")).toBeVisible();
    expect(await overflowing(), "the results").toEqual([]);
  });
}
