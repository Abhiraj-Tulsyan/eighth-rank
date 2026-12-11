/**
 * Learn → Board vision → Checks and captures, in a real browser: moves played
 * on the board by dragging and clicking, each counted or explained and put
 * back; Done by button and by Enter; what was missed, named and drawn.
 *
 * The position is one of the drill's 500, drawn at random. What it should
 * count is worked out here with chessops from the position the board shows,
 * by the rules (a move counts once per from-to pair; a promotion is a check if
 * any piece it may become gives check; castling never captures; en passant
 * does), not by the app's own code.
 */
import type { Page } from "@playwright/test";
import { Chess } from "chessops/chess";
import { parseFen } from "chessops/fen";
import { makeSan } from "chessops/san";
import type { NormalMove, Role } from "chessops/types";
import { makeSquare, squareFile, squareRank } from "chessops/util";
import { expect, test } from "./fixtures";
import { clickMove, dragMove, openApp, openLearnSection, panelOverflow } from "./helpers";

interface Expected {
  /** [from, to, SAN] of each check and each capture. */
  checks: [string, string, string][];
  captures: [string, string, string][];
  /** A legal move that neither checks nor captures (and is not castling). */
  quiet: [string, string, string];
  /** A square the side to move's king can never reach in one move, and is not its own piece's. */
  kingNowhere: [string, string];
}

const PROMOTIONS: Role[] = ["queen", "rook", "bishop", "knight"];

function expected(fen: string): Expected {
  const pos = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
  const checks: [string, string, string][] = [];
  const captures: [string, string, string][] = [];
  let quiet: [string, string, string] | null = null;
  for (const [from, dests] of pos.allDests()) {
    const piece = pos.board.get(from);
    if (!piece) continue;
    for (const to of dests) {
      const own = pos.board.get(to);
      const castling = piece.role === "king" && own?.color === piece.color;
      const lastRank = squareRank(to) === (piece.color === "white" ? 7 : 0);
      const variants: NormalMove[] =
        piece.role === "pawn" && lastRank
          ? PROMOTIONS.map((promotion) => ({ from, to, promotion }))
          : [{ from, to }];
      const checking = variants.find((m) => {
        const after = pos.clone();
        after.play(m);
        return after.isCheck();
      });
      const san = makeSan(pos, checking ?? (variants[0] as NormalMove));
      // On the board castling is the king's two-square move.
      const shownTo = castling
        ? makeSquare((squareFile(to) > squareFile(from) ? 6 : 2) + 8 * squareRank(from))
        : makeSquare(to);
      const move: [string, string, string] = [makeSquare(from), shownTo, san];
      const capture =
        (own !== undefined && own.color !== piece.color) ||
        (piece.role === "pawn" && to === pos.epSquare && squareFile(from) !== squareFile(to));
      if (checking) checks.push(move);
      if (capture) captures.push(move);
      if (!checking && !capture && !castling && !(piece.role === "pawn" && lastRank)) quiet ??= move;
    }
  }
  // A square two or more steps from the king (not two along its rank, which would be castling).
  const king = pos.board.kingOf(pos.turn) as number;
  const df = (sq: number) => Math.abs(squareFile(sq) - squareFile(king));
  const dr = (sq: number) => Math.abs(squareRank(sq) - squareRank(king));
  const nowhere = Array.from({ length: 64 }, (_, sq) => sq).find(
    (sq) => Math.max(df(sq), dr(sq)) >= 2 && !(dr(sq) === 0 && df(sq) === 2) && !pos.board[pos.turn].has(sq),
  );
  if (!quiet || nowhere === undefined)
    throw new Error(`no quiet move or no square out of the king's reach: ${fen}`);
  return { checks, captures, quiet, kingNowhere: [makeSquare(king), makeSquare(nowhere)] };
}

async function openDrill(page: Page) {
  await openApp(page);
  await openLearnSection(page, "Board vision");
  await page
    .getByRole("list", { name: "Board vision drills" })
    .getByRole("button", { name: "Checks and captures" })
    .click();
  await expect(page.getByTestId("vision-drill")).toHaveText("Checks and captures");
}

async function choose(page: Page, group: string, label: string) {
  await page.getByRole("radiogroup", { name: group }).getByText(label, { exact: true }).click();
}

const fenShown = async (page: Page) => (await page.locator("[data-fen]").getAttribute("data-fen")) as string;
const tries = async (page: Page) => Number(await page.getByTestId("hunt-status").getAttribute("data-tries"));
const lastTry = (page: Page) => page.getByTestId("hunt-try");
const mark = (page: Page, kind: string) => page.locator(`[data-testid="board"] [data-mark="${kind}"]`);

/** The square of each piece on the board, as chessground draws them. */
async function pieces(page: Page): Promise<Record<string, string>> {
  return page
    .locator('[data-testid="board"] piece:not(.ghost)')
    .evaluateAll((els) =>
      Object.fromEntries(
        (els as (HTMLElement & { cgKey: string })[]).map((e) => [
          e.cgKey,
          e.className.replace(/ ?(anim|fading|dragging)/g, ""),
        ]),
      ),
    );
}

/** Plays a move like a person, by drag or by clicks, and waits until the drill has taken it. */
async function tryMove(page: Page, [from, to]: readonly string[], how: "drag" | "click" = "click") {
  const before = await tries(page);
  if (how === "drag") await dragMove(page, from as string, to as string);
  else await clickMove(page, from as string, to as string);
  await expect.poll(() => tries(page)).toBe(before + 1);
}

test.describe("learn: checks and captures", () => {
  test("every check, then every capture, on the board; a wrong try says why; what was missed is named and drawn", async ({
    page,
  }) => {
    await openDrill(page);
    await expect(page.getByRole("radiogroup", { name: "Length" }).getByRole("radio")).toHaveCount(2);
    await choose(page, "Board seen from", "Black");
    await choose(page, "Length", "5 positions");
    await page.getByRole("button", { name: "Start" }).click();
    await expect(page.getByTestId("vision-counter")).toHaveText("1 / 5");
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await expect(page.getByTestId("vision-prompt")).toHaveText("Every check");
    const fen = await fenShown(page);
    expect(fen.split(" ")[1]).toBe("b"); // seen from Black: Black to move
    const want = expected(fen);
    const position = await pieces(page);

    // Every check but the last, the first by dragging; each goes back once counted.
    const [missedCheck] = want.checks.slice(-1);
    for (const [i, move] of want.checks.slice(0, -1).entries()) {
      await tryMove(page, move, i === 0 ? "drag" : "click");
      await expect(lastTry(page)).toHaveText(`${move[2]} gives check.`);
      await expect.poll(() => pieces(page)).toEqual(position);
    }
    await expect(page.getByTestId("hunt-found")).toContainText(`Checks found (${want.checks.length - 1})`);
    // A quiet move is a wrong try: it says why, goes back, and its square gets a cross.
    await tryMove(page, want.quiet);
    await expect(lastTry(page)).toHaveText(`${want.quiet[2]} is not a check.`);
    await expect(lastTry(page)).toHaveAttribute("data-verdict", "wrong");
    await expect(mark(page, "wrong")).toHaveAttribute("data-square", want.quiet[1]);
    await expect.poll(() => pieces(page)).toEqual(position);

    await page.keyboard.press("Enter"); // Done with the checks
    await expect(page.getByTestId("vision-prompt")).toHaveText("Every capture");
    await expect(page.getByTestId("hunt-found")).toContainText("Captures found (0)");
    for (const move of want.captures) {
      await tryMove(page, move);
      await expect(lastTry(page)).toHaveAttribute("data-verdict", "found");
    }
    await page.getByRole("button", { name: /^Done: no more captures/ }).click();

    const feedback = page.getByTestId("vision-feedback");
    await expect(feedback).toHaveAttribute("data-correct", "false");
    await expect(feedback).toContainText("Not all found");
    await expect(page.getByTestId("vision-sentence")).toContainText(`you missed ${missedCheck?.[2]}`);
    const checksList = page.getByRole("list", { name: "Checks" });
    await expect(
      checksList.getByRole("listitem").filter({ hasText: `You missed ${missedCheck?.[2]}` }),
    ).toHaveCount(1);
    await expect(page.getByRole("list", { name: "Captures" }).getByRole("listitem")).toHaveCount(
      want.captures.length,
    );
    await expect(mark(page, "missed").first()).toBeVisible();
    expect(
      await mark(page, "missed").evaluateAll((els) => els.map((e) => e.getAttribute("data-square"))),
    ).toContain(missedCheck?.[1]);
    await expect(page.getByTestId("hunt-wrong")).toHaveText(`${want.quiet[2]} is not a check.`);

    await page.keyboard.press("Enter"); // the next position
    await expect(page.getByTestId("vision-counter")).toHaveText("2 / 5");
    await expect(page.getByTestId("vision-prompt")).toHaveText("Every check");
  });

  test("everything found and no wrong try is right; a move not allowed is explained and counts as wrong", async ({
    page,
  }) => {
    await openDrill(page);
    await choose(page, "Board seen from", "White");
    await page.getByRole("button", { name: "Start" }).click();
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "white");
    let want = expected(await fenShown(page));
    for (const move of want.checks) await tryMove(page, move);
    await tryMove(page, want.checks[0] as [string, string, string]); // again: not a wrong try
    await expect(lastTry(page)).toHaveText(`You found ${want.checks[0]?.[2]} already.`);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("vision-prompt")).toHaveText("Every capture");
    for (const move of want.captures) await tryMove(page, move, "drag");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("vision-feedback")).toHaveAttribute("data-correct", "true");
    await expect(page.getByTestId("vision-feedback")).toContainText("All found");
    await expect(page.getByTestId("vision-score")).toHaveText(
      "1 of 1 positions with everything found and no wrong try",
    );
    await expect(mark(page, "missed")).toHaveCount(0);

    await page.keyboard.press("Enter");
    await expect(page.getByTestId("vision-counter")).toHaveText("2 / 10");
    want = expected(await fenShown(page));
    // A king two squares away (not castling) cannot get there (FIDE Art. 3.8).
    await tryMove(page, want.kingNowhere);
    await expect(lastTry(page)).toHaveText(
      `A king cannot move from ${want.kingNowhere[0]} to ${want.kingNowhere[1]}.`,
    );
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("vision-prompt")).toHaveText("Every capture");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("vision-feedback")).toContainText("Not all found");
    await expect(page.getByTestId("vision-sentence")).toContainText("1 wrong try.");
  });

  for (const [width, height, fontScale] of [
    [900, 600, 1], // the app's smallest window
    [1280, 800, 1.3], // a wider system font, or larger text
  ] as const) {
    test(`nothing in its panel overflows at ${width}×${height}, text ×${fontScale}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript((scale) => {
        document.addEventListener("DOMContentLoaded", () => {
          document.documentElement.style.fontSize = `${16 * scale}px`;
        });
      }, fontScale);
      await openDrill(page);
      expect(await panelOverflow(page), "the drill page").toEqual([]);
      await choose(page, "Board seen from", "White"); // the progress shown is White's
      await page.getByRole("button", { name: "Start" }).click();
      await expect(page.getByTestId("vision-prompt")).toHaveText("Every check");
      expect(await panelOverflow(page), "the checks").toEqual([]);
      const want = expected(await fenShown(page));
      await tryMove(page, want.checks[0] as [string, string, string]);
      await tryMove(page, want.quiet);
      expect(await panelOverflow(page), "a wrong try").toEqual([]);
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("vision-prompt")).toHaveText("Every capture");
      await tryMove(page, want.captures[0] as [string, string, string]);
      expect(await panelOverflow(page), "the captures").toEqual([]);
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("hunt-result")).toBeVisible();
      expect(await panelOverflow(page), "the result").toEqual([]);
      await page.getByRole("button", { name: "Stop the session" }).click();
      await expect(page.getByTestId("vision-results")).toBeVisible();
      expect(await panelOverflow(page), "the session's results").toEqual([]);
      await page.getByRole("button", { name: "Done" }).click();
      await expect(page.getByTestId("vision-summary")).toContainText("Your last 1 position");
      expect(await panelOverflow(page), "the progress").toEqual([]);
    });
  }
});
