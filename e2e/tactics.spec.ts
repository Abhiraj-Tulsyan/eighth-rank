/**
 * Learn → Tactics and mates in a real browser: a step of the puzzle path
 * solved on the board (8 of 10 at the first try), its progress kept across a
 * reload, a checkmate pattern's lesson, the red tint on a wrong move, and
 * nothing overflowing the panel. The puzzles are the real first rounds of
 * the bundled set (lichess, CC0; src/test/e2e/tacticsPuzzles.ts); the moves
 * played are lichess's published solutions.
 */
import type { Page } from "@playwright/test";
import { BACK_RANK_ROUND, MATE_IN_1_ROUND } from "../src/test/e2e/tacticsPuzzles";
import { expect, test } from "./fixtures";
import { boardPlacement, clickMove, openApp, openLearnSection, panelOverflow } from "./helpers";

const feedback = (page: Page) => page.getByTestId("puzzle-feedback");
const counter = (page: Page) => page.getByTestId("tactics-counter");
/** The squares tinted red after a wrong move, "from" or "to" and the square. */
const wrongTint = (page: Page) =>
  page
    .locator('[data-testid="board"] [data-mark="wrong-move"]')
    .evaluateAll((els) => els.map((e) => `${e.getAttribute("data-end")} ${e.getAttribute("data-square")}`));
const boxes = (page: Page) =>
  page
    .getByRole("list", { name: "This round" })
    .locator("li")
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-result")));

/** The piece on a square, as chessground draws it ("white rook"), or null. */
async function pieceOn(page: Page, square: string): Promise<string | null> {
  return page
    .locator('[data-testid="board"] piece:not(.ghost)')
    .evaluateAll(
      (els, sq) =>
        (els as (HTMLElement & { cgKey: string })[])
          .find((e) => e.cgKey === sq)
          ?.className.replace(/ ?(anim|fading|dragging)/g, "") ?? null,
      square,
    );
}

async function openTactics(page: Page) {
  await openApp(page);
  await openLearnSection(page, "Tactics and mates");
}

/** As if the app had been used before: these settings are stored (the e2e build keeps them in the tab). */
async function storedSettings(page: Page, entries: [string, string][]) {
  await page.addInitScript((list) => {
    if (!sessionStorage.getItem("eighth-rank-e2e-settings"))
      sessionStorage.setItem("eighth-rank-e2e-settings", JSON.stringify(list));
  }, entries);
}

/** Solves the puzzle on the board with lichess's answer (the move after the opponent's first). */
async function solve(page: Page, uci: string) {
  await expect(feedback(page)).toHaveText(/^Your turn/);
  await clickMove(page, uci.slice(0, 2), uci.slice(2, 4));
  await expect(feedback(page)).toHaveText("Solved!");
}

test.describe("learn: tactics and mates", () => {
  test("a step solved: 8 of 10 at the first try ticks Mate in 1 and suggests the next; kept after a reload", async ({
    page,
  }) => {
    await openTactics(page);
    const steps = page.getByRole("list", { name: "Puzzle path steps" });
    await expect(steps.getByRole("button")).toHaveCount(7);
    await expect(steps.getByRole("button", { name: "Mate in 1" })).toHaveAttribute("data-suggested", "");
    await steps.getByRole("button", { name: "Mate in 1" }).click();
    await expect(page.getByTestId("tactics-topic")).toHaveText("1. Mate in 1");
    // The example, with its move as a green arrow; stepping forward plays it: Rb8#.
    await expect(page.locator('[data-testid="board"] svg.cg-shapes line')).toHaveAttribute(
      "stroke",
      "#15781B",
    );
    await page.getByRole("button", { name: "Forward" }).click();
    await expect.poll(() => pieceOn(page, "b8")).toBe("white rook");
    await page.getByRole("button", { name: "Solve 10 puzzles" }).click();

    for (const [i, puzzle] of MATE_IN_1_ROUND.entries()) {
      await expect(counter(page)).toHaveText(`Puzzle ${i + 1} of 10`);
      const answer = puzzle.moves[1] as string;
      if (i === 2) {
        // Lichess u9XnM: a pawn move is not the mate (Rh8#). Its squares are tinted red.
        await expect(feedback(page)).toHaveText(/^Your turn/);
        await clickMove(page, "a3", "a4");
        await expect(feedback(page)).toHaveText("That's not the move. Try again.");
        await expect.poll(() => wrongTint(page)).toEqual(["from a3", "to a4"]);
        await clickMove(page, answer.slice(0, 2), answer.slice(2, 4));
        await expect.poll(() => wrongTint(page)).toEqual([]);
        await expect(feedback(page)).toHaveText("Done, but with a mistake: it does not count as solved.");
      } else if (i === 6) {
        // The hint marks the piece; solved with it, the puzzle does not count.
        await expect(feedback(page)).toHaveText(/^Your turn/);
        await page.getByRole("button", { name: "Hint" }).click();
        await expect(
          page.locator('[data-testid="board"] square.marked').filter({ visible: true }),
        ).toHaveCount(1);
        await solve(page, answer);
        await expect(page.getByTestId("tactics-hinted")).toBeVisible();
      } else {
        await solve(page, answer);
      }
      await page.getByRole("button", { name: i === 9 ? "See your score" : "Next puzzle" }).click();
    }

    await expect(page.getByTestId("tactics-score")).toHaveText("8 of 10 at the first try");
    await expect(page.getByTestId("tactics-verdict")).toHaveText("Step done!");
    expect(await boxes(page)).toEqual([
      "right",
      "right",
      "missed",
      "right",
      "right",
      "right",
      "missed",
      "right",
      "right",
      "right",
    ]);
    await page.getByRole("button", { name: "Next step: Hanging pieces" }).click();
    await expect(page.getByTestId("tactics-topic")).toHaveText("2. Hanging pieces");
    await page.getByRole("button", { name: "Back to the steps" }).click();
    await expect(steps.getByRole("button", { name: "Mate in 1" })).toHaveAttribute("data-finished", "");
    await expect(steps.getByRole("button", { name: "Hanging pieces" })).toHaveAttribute("data-suggested", "");
    await expect(page.getByTestId("tactics-overall")).toHaveText("1 of 7 steps done.");

    // Progress is a setting: kept after a reload (as after a restart).
    await page.reload();
    await openTactics(page);
    await expect(steps.getByRole("button", { name: "Mate in 1" })).toHaveAttribute("data-finished", "");
    await expect(page.getByTestId("tactics-overall")).toHaveText("1 of 7 steps done.");
  });

  test("a round left halfway carries on where it was; showing the solution does not count", async ({
    page,
  }) => {
    await storedSettings(page, [
      [
        "learn.tactics",
        '{"done":[],"topics":{"mate-in-1":{"round":0,"results":[true,true,false],"best":0}}}',
      ],
    ]);
    await openTactics(page);
    await expect(
      page.getByRole("list", { name: "Puzzle path steps" }).getByTitle("Puzzles played in this round"),
    ).toHaveText("3/10");
    await page.getByRole("button", { name: "Mate in 1", exact: true }).click();
    await page.getByRole("button", { name: "Carry on: puzzle 4 of 10" }).click();
    await expect(counter(page)).toHaveText("Puzzle 4 of 10");
    expect(await boxes(page)).toEqual([
      "right",
      "right",
      "missed",
      "current",
      "open",
      "open",
      "open",
      "open",
      "open",
      "open",
    ]);
    await expect(feedback(page)).toHaveText(/^Your turn/);
    // Lichess l5ZKO: 21…Nf6, then 22.Qxg7# (by hand from its position).
    const afterNf6 = "r2q2k1/4b1p1/1n2pn1r/p2p3N/1p1P1PQ1/1P2P3/P2B2PP/R4RK1";
    await page.getByRole("button", { name: "Show solution" }).click();
    await expect(feedback(page)).toHaveText("Here is the solution.");
    // The board stays at the move to find; → shows the mate.
    const shown = page.getByRole("list", { name: "Moves" }).locator("[data-current]");
    await expect(shown).toHaveText("Nf6");
    await expect.poll(() => boardPlacement(page)).toBe(afterNf6);
    await page.keyboard.press("ArrowRight");
    await expect(shown).toHaveText("Qxg7#");
    await expect
      .poll(() => boardPlacement(page))
      .toBe("r2q2k1/4b1Q1/1n2pn1r/p2p3N/1p1P1P2/1P2P3/P2B2PP/R4RK1");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect.poll(() => boardPlacement(page)).toBe(afterNf6);
    await page.getByRole("button", { name: "Next puzzle" }).click();
    await expect(counter(page)).toHaveText("Puzzle 5 of 10");
    expect((await boxes(page)).slice(0, 5)).toEqual(["right", "right", "missed", "missed", "current"]);
  });

  test("a checkmate pattern: the final position, how to spot it, then its puzzles", async ({ page }) => {
    await openTactics(page);
    await page.getByText("Checkmate patterns").click();
    await expect(page.getByRole("radio", { name: "Checkmate patterns" })).toBeChecked();
    const patterns = page.getByRole("list", { name: "Checkmate patterns" });
    await expect(patterns.getByRole("button")).toHaveCount(10);
    await patterns.getByRole("button", { name: "Smothered mate" }).click();
    await expect(page.getByTestId("tactics-topic")).toHaveText("2. Smothered mate");
    await expect(page.getByTestId("tactics-recognise")).toContainText("How to spot it:");
    await expect(page.getByTestId("tactics-example")).toContainText("Nf7#");
    // The mate on the board: the knight on f7, the king in check in its corner.
    await expect.poll(() => pieceOn(page, "f7")).toBe("white knight");
    await expect(page.locator('[data-testid="board"] square.check')).toHaveCount(1);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect.poll(() => pieceOn(page, "g5")).toBe("white knight");
    await page.getByRole("button", { name: "Back to the patterns" }).click();
    await patterns.getByRole("button", { name: "Back-rank mate" }).click();
    await page.getByRole("button", { name: "Solve 10 puzzles" }).click();
    // Lichess J02G9: after 35. Rd7, Black mates in two (Ra1+ Rd1 Rxd1#).
    const first = BACK_RANK_ROUND[0];
    expect(first?.id).toBe("J02G9");
    await expect(page.getByTestId("puzzle-last-move")).toHaveText("White played 35. Rd7");
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await clickMove(page, "a7", "a1");
    await expect(feedback(page)).toHaveText("Correct! Keep going.");
    await expect(feedback(page)).toHaveText(/^Your turn/); // White's reply Rd1 came by itself
    await clickMove(page, "a1", "d1");
    await expect(feedback(page)).toHaveText("Solved!");
    await expect(page.getByRole("button", { name: "Next puzzle" })).toBeVisible();
  });

  for (const [width, height, fontScale] of [
    [1280, 800, 1],
    [900, 600, 1], // the app's smallest window
    [1280, 800, 1.3], // a wider system font, or larger text
  ] as const) {
    test(`nothing in the Tactics and mates panel overflows its width at ${width}×${height}, text ×${fontScale}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript((scale) => {
        document.addEventListener("DOMContentLoaded", () => {
          document.documentElement.style.fontSize = `${16 * scale}px`;
        });
      }, fontScale);
      // Nine puzzles of the round played already: the score page is one puzzle away.
      await storedSettings(page, [
        [
          "learn.tactics",
          '{"done":["forks"],"topics":{"mate-in-1":{"round":0,"results":[true,true,true,true,true,true,true,true,false],"best":0}}}',
        ],
      ]);
      await openTactics(page);
      await expect(page.getByRole("list", { name: "Puzzle path steps" })).toBeVisible();
      expect(await panelOverflow(page), "the puzzle path").toEqual([]);
      await page.getByText("Checkmate patterns").click();
      await expect(page.getByRole("list", { name: "Checkmate patterns" })).toBeVisible();
      expect(await panelOverflow(page), "the checkmate patterns").toEqual([]);
      await page.getByRole("button", { name: "Swallow's tail mate", exact: true }).click(); // the longest texts
      await expect(page.getByTestId("tactics-explanation")).toBeVisible();
      expect(await panelOverflow(page), "a pattern's lesson").toEqual([]);
      await page.getByRole("button", { name: "Back to the patterns" }).click();
      await page.getByText("Puzzle path").click();
      await page.getByRole("button", { name: "Mate in 1", exact: true }).click();
      await page.getByRole("button", { name: "Carry on: puzzle 10 of 10" }).click();
      await expect(counter(page)).toHaveText("Puzzle 10 of 10");
      await expect(feedback(page)).toHaveText(/^Your turn/);
      expect(await panelOverflow(page), "a puzzle").toEqual([]);
      await page.getByRole("button", { name: "Hint" }).click();
      await clickMove(page, "a7", "a6"); // lichess lqelN, Black to move: not the mate (Qxh2#)
      await expect(feedback(page)).toHaveText("That's not the move. Try again.");
      expect(await panelOverflow(page), "a wrong move").toEqual([]);
      const answer = MATE_IN_1_ROUND[9]?.moves[1] as string;
      await clickMove(page, answer.slice(0, 2), answer.slice(2, 4));
      await expect(feedback(page)).toHaveText("Done, but with a mistake: it does not count as solved.");
      await expect(page.getByRole("list", { name: "Moves" })).toBeVisible();
      expect(await panelOverflow(page), "a finished puzzle's moves").toEqual([]);
      await page.getByRole("button", { name: "See your score" }).click();
      await expect(page.getByTestId("tactics-score")).toHaveText("8 of 10 at the first try");
      expect(await panelOverflow(page), "the score").toEqual([]);
    });
  }
});
