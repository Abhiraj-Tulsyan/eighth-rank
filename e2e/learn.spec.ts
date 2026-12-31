import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import {
  clickMove,
  clickSquare,
  controlSizes,
  dragMove,
  expectMoves,
  moves,
  openApp,
  openLearnSection,
  panelOverflow,
} from "./helpers";

/** Opens Learn → Openings (Basics opens first). */
async function openLearn(page: Page) {
  await openApp(page);
  await openLearnSection(page, "Openings");
}

/** Another Learn section, from the menu (Learn is open, so its sections are shown). */
async function openSection(page: Page, name: string) {
  const link = page.getByRole("navigation", { name: "Main" }).getByRole("link", { name, exact: true });
  await link.click();
  await expect(link).toHaveAttribute("aria-current", "page");
}

async function openRuyLopez(page: Page) {
  await page.getByLabel("Search openings").fill("C60");
  await page.getByRole("button", { name: "C60 Ruy Lopez", exact: true }).click();
  await expect(page.getByTestId("opening-name")).toHaveText("C60 Ruy Lopez");
}

const arrows = (page: Page) => page.locator('[data-testid="board"] svg.cg-shapes line');

test.describe("learn: the menu", () => {
  test("Learn's sections are listed under it while Learn is open, each a page of its own", async ({
    page,
  }) => {
    await openApp(page);
    const nav = page.getByRole("navigation", { name: "Main" });
    const learn = nav.getByRole("link", { name: "Learn", exact: true });
    const section = (name: string) => nav.getByRole("link", { name, exact: true });
    const names = ["Basics", "Tactics and mates", "Board vision", "Openings", "Endgames", "Championships"];
    await expect(learn).toHaveAttribute("aria-expanded", "false");
    await expect(section("Basics")).toHaveCount(0); // folded away: not shown, not reachable

    await learn.click();
    await expect(page).toHaveURL(/#\/learn\/basics$/);
    await expect(page.getByRole("list", { name: "Basics lessons" })).toBeVisible();
    await expect(learn).toHaveAttribute("aria-expanded", "true");
    for (const name of names) await expect(section(name)).toBeVisible();
    await expect(nav.locator('[aria-current="page"]')).toHaveText(["Basics"]);
    await expect(page.getByTestId("learn-panel").getByRole("tab")).toHaveCount(0);

    // By keyboard: from Learn, Tab goes down the sections; Enter opens one.
    await learn.focus();
    await page.keyboard.press("Tab");
    await expect(section("Basics")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(section("Tactics and mates")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(section("Board vision")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("list", { name: "Board vision drills" })).toBeVisible();
    await expect(page).toHaveURL(/#\/learn\/vision$/);
    await expect(nav.locator('[aria-current="page"]')).toHaveText(["Board vision"]);

    // Away and back: Learn comes back to the section left last, which keeps its place.
    await page.getByRole("button", { name: "Diagonals" }).click();
    await nav.getByRole("link", { name: "Play", exact: true }).click();
    await expect(learn).toHaveAttribute("aria-expanded", "false");
    await expect(section("Board vision")).toHaveCount(0);
    await learn.click();
    await expect(page.getByTestId("vision-drill")).toHaveText("Diagonals");
    await expect(page).toHaveURL(/#\/learn\/vision$/);
  });

  for (const [width, height, fontScale] of [
    [900, 600, 1], // the app's smallest window
    [1280, 800, 1.3], // a wider system font, or larger text
    [1280, 780, 1], // a little lower than the app's window at the first start
    [1366, 768, 1], // a small laptop's screen
  ] as const) {
    test(`the sections fit in the menu at ${width}×${height}, text ×${fontScale}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript((scale) => {
        document.addEventListener("DOMContentLoaded", () => {
          document.documentElement.style.fontSize = `${16 * scale}px`;
        });
      }, fontScale);
      await openApp(page);
      await openLearnSection(page, "Championships");
      const nav = page.getByRole("navigation", { name: "Main" });
      // Every label inside the menu's width (a long one wraps) and every link at least 24 px high.
      const outside = await nav.evaluate((el) => {
        const menu = (el.closest("nav") as HTMLElement).getBoundingClientRect();
        return [...el.querySelectorAll<HTMLElement>("a, a *")]
          .filter((e) => {
            const r = e.getBoundingClientRect();
            return r.width > 0 && (r.left < menu.left - 0.5 || r.right > menu.right + 0.5);
          })
          .map((e) => e.textContent);
      });
      expect(outside).toEqual([]);
      for (const size of await controlSizes(page, 'nav[aria-label="Main"] a')) {
        expect(size).toBeGreaterThanOrEqual(24);
      }

      // As wide as the fonts of Windows and macOS (GitHub's, DejaVu Sans, is much wider).
      await page.addStyleTag({
        content: ":root { --mantine-font-family: 'Liberation Sans', sans-serif !important; }",
      });
      // And its height (#170). Which links are cut by an edge or past it, and which edges fade out.
      const past = () =>
        nav.evaluate((el) => {
          const menu = el.closest(".mantine-ScrollArea-viewport") as HTMLElement;
          const { top, bottom } = menu.getBoundingClientRect();
          const names = (cut: (r: DOMRect) => boolean) =>
            [...el.querySelectorAll("a")].filter((a) => cut(a.getBoundingClientRect())).map((a) => a.text);
          return {
            above: names((r) => r.top < top - 0.5),
            below: names((r) => r.bottom > bottom + 0.5),
            faded: ["top", "bottom"].filter((edge) => menu.hasAttribute(`data-fade-${edge}`)),
          };
        });
      const learn = nav.getByRole("link", { name: "Learn", exact: true });
      const ordinary = height > 600 && fontScale === 1; // then all of it is in view
      const inView = async (open: string) => {
        await expect(nav.getByRole("link", { name: open, exact: true })).toHaveAttribute(
          "aria-current",
          "page",
        );
        await expect(async () => {
          const { above, below, faded } = await past();
          expect([...above, ...below]).not.toContain(open);
          if (ordinary) expect([...above, ...below]).toEqual([]);
          else expect([...above, ...below].length).toBeGreaterThan(0);
          expect(faded).toEqual([...(above.length ? ["top"] : []), ...(below.length ? ["bottom"] : [])]);
        }).toPass({ timeout: 3000 });
      };
      await inView("Championships");
      // Away and back: Learn opens the section left last, and it is in view again.
      await nav.getByRole("link", { name: "Play", exact: true }).click();
      await learn.click();
      await inView("Championships");
      // Opened at its first section, Learn stays under the pointer.
      await nav.getByRole("link", { name: "Basics", exact: true }).click();
      await nav.getByRole("link", { name: "Play", exact: true }).click();
      await expect(learn).toHaveAttribute("aria-expanded", "false");
      const before = await learn.boundingBox();
      await learn.click();
      await inView("Basics");
      expect(await learn.boundingBox()).toEqual(before);
    });
  }

  test("the open section stays in view when the window gets smaller", async ({ page }) => {
    await openApp(page);
    await openLearnSection(page, "Championships");
    const open = page.getByRole("link", { name: "Championships", exact: true });
    await expect(open).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 900, height: 600 });
    await expect(open).toBeInViewport({ ratio: 1 });
  });
});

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

  test("an opening for Black is seen from Black's side; turned round, the board still takes the moves", async ({
    page,
  }) => {
    await openLearn(page);
    await page.getByLabel("Search openings").fill("Sicilian Defense");
    await page.getByRole("button", { name: "B20 Sicilian Defense", exact: true }).click();
    const board = page.getByTestId("board");
    await expect(board).toHaveAttribute("data-orientation", "black");
    await page.getByRole("button", { name: "Practise as Black" }).click();
    await expectMoves(page, ["e4"]);
    await page.getByRole("button", { name: "Flip board" }).click();
    await expect(board).toHaveAttribute("data-orientation", "white");
    await expect(page.locator(".cg-wrap.orientation-white")).toBeVisible(); // drawn so, too
    await expectMoves(page, ["e4"]); // the practice goes on
    await clickMove(page, "c7", "c5");
    await expect(page.getByTestId("practice-status")).toHaveText("Line complete");
  });

  test("opens an opening in Analysis", async ({ page }) => {
    await openLearn(page);
    await openRuyLopez(page);
    await page.getByRole("button", { name: "Analyse" }).click();
    await expect(page.getByRole("heading", { name: "Analysis" })).toBeVisible();
    // The move by its name: Analysis may already show its mark (★ …) next to it (#92).
    await expect(page.locator('[aria-label="Moves"] [data-current]')).toHaveAccessibleName("Bb5");
  });
});

test.describe("learn: endgames", () => {
  test("plays a position against the computer, then starts it again", async ({ page }) => {
    await openLearn(page);
    await openSection(page, "Endgames");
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

  test("an endgame played out opens in Analysis at its last move", async ({ page }) => {
    await openLearn(page);
    await openSection(page, "Endgames");
    await page.getByRole("button", { name: "Queen checkmate" }).click();
    await clickMove(page, "e1", "e2");
    await expect.poll(async () => (await moves(page)).length).toBe(2);
    const played = await moves(page);
    await page.getByRole("button", { name: "Analyse" }).click();
    await expect(page.getByRole("heading", { name: "Analysis" })).toBeVisible();
    await expect(page.locator('[aria-label="Moves"]')).toContainText(played[0] ?? "");
    await expect(page.locator('[aria-label="Moves"] [data-current]')).toHaveAccessibleName(played[1] ?? "");
  });

  test("a draw position counts the moves, and the computer starts when it has the move", async ({ page }) => {
    await openLearn(page);
    await openSection(page, "Endgames");
    await page.getByRole("button", { name: "Queen vs c-pawn (draw)" }).click();
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await expect.poll(async () => (await moves(page)).length).toBe(1); // White's first move
    await expect(page.getByTestId("endgame-moves")).toHaveText("0 / 20");
    // The buttons under the moves say everything ("Next position", not "Next positi").
    expect(await panelOverflow(page)).toEqual([]);
  });
});

test.describe("learn: World Championship games", () => {
  test("opens a game, steps through it, and opens it in Analysis", async ({ page }) => {
    await openLearn(page);
    await openSection(page, "Championships");
    await expect(page.getByRole("tab", { name: "Matches" })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("button", { name: "1886 · Steinitz – Zukertort" }).click();
    await page.getByRole("button", { name: "Game 1: Zukertort – Steinitz, 0-1" }).click();
    await expect(page.getByTestId("wcc-game")).toHaveText("Zukertort – Steinitz · 0-1");
    expect((await moves(page)).slice(0, 4)).toEqual(["d4", "d5", "c4", "c6"]);

    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(page.locator('[aria-label="Moves"] [data-current]')).toHaveText("d5");
    await page.getByRole("button", { name: "Analyse" }).click();
    await expect(page.getByRole("heading", { name: "Analysis" })).toBeVisible();
    await expect(page.locator('[aria-label="Moves"] [data-current]')).toHaveAccessibleName("d5");
    await page.keyboard.press("End");
    await expect(page.locator('[aria-label="Moves"] [data-current]')).toHaveAccessibleName("Bf4"); // 46...Bf4, 0-1
  });
});

test.describe("learn: World Rapid and World Blitz", () => {
  /** Learn → Championships → World Rapid (or Blitz). */
  async function openPart(page: Page, part: "World Rapid" | "World Blitz") {
    await openLearn(page);
    await openSection(page, "Championships");
    await page.getByRole("tab", { name: part }).click();
    await expect(page.getByRole("list", { name: `${part} editions` })).toBeVisible();
  }

  test("browses an edition: year and section, a round, its boards, a game; back the same way", async ({
    page,
  }) => {
    await openPart(page, "World Rapid");
    const editions = page.getByRole("list", { name: "World Rapid editions" });
    // 2024 and 2025, open and women's; the champion as FIDE reported them.
    await expect(editions.getByRole("button")).toHaveCount(4);
    const open2025 = editions.getByRole("button", { name: "World Rapid 2025 · Open" });
    await expect(open2025).toContainText("Magnus Carlsen");
    expect(await panelOverflow(page), "the editions").toEqual([]);

    await open2025.click();
    await expect(page.getByTestId("swiss-section")).toHaveText("World Rapid 2025 · Open");
    await expect(page.getByTestId("swiss-champion")).toHaveText("Champion: Magnus Carlsen");
    const rounds = page.getByRole("list", { name: "Rounds" });
    await expect(rounds.getByRole("button")).toHaveCount(13);
    await rounds.getByRole("button", { name: /^Round 1, / }).click();

    await expect(page.getByTestId("swiss-round")).toHaveText("Round 1");
    const boards = page.getByRole("list", { name: "Boards" });
    await expect(boards.getByRole("button").first()).toHaveAccessibleName(
      "Board 1: Carlsen, Magnus – Lodici, Lorenzo, 1-0",
    );
    expect(await panelOverflow(page), "a round's boards").toEqual([]);
    await boards.getByRole("button").first().click();

    await expect(page.getByTestId("wcc-game")).toHaveText("Carlsen, Magnus – Lodici, Lorenzo · 1-0");
    await expect(page.getByTestId("wcc-game-detail")).toHaveText(
      "Round 1, board 1 · FIDE World Rapid Championship 2025 · Doha · 2025.12.26",
    );
    expect((await moves(page)).slice(0, 4)).toEqual(["d4", "Nf6", "c4", "e6"]);
    await page.keyboard.press("End");
    await expect(page.locator('[aria-label="Moves"] [data-current]')).toHaveText("Nf3"); // 47.Nf3, 1-0
    expect(await panelOverflow(page), "the game").toEqual([]);

    await page.getByRole("button", { name: "Back to the games" }).click();
    await expect(page.getByTestId("swiss-round")).toHaveText("Round 1");
    await page.getByRole("button", { name: "All rounds" }).click();
    await expect(rounds).toBeVisible();
    await page.getByRole("button", { name: "All editions" }).click();
    await expect(editions).toBeVisible();
  });

  test("a player filter lists every game of that player in the edition", async ({ page }) => {
    await openPart(page, "World Rapid");
    await page.getByRole("button", { name: "World Rapid 2025 · Open" }).click();
    const find = page.getByRole("textbox", { name: "Find a player" });
    await find.fill("c");
    await expect(page.getByTestId("swiss-found")).toHaveText("Type at least two letters of a name");
    await find.fill("zzzz");
    await expect(page.getByTestId("swiss-found")).toHaveText("No player of that name");
    await find.fill("carlsen");
    // He played all 13 rounds.
    await expect(page.getByTestId("swiss-found")).toHaveText("13 games");
    const games = page.getByRole("list", { name: "Games of the player" }).getByRole("button");
    await expect(games).toHaveCount(13);
    for (const name of await games.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""))) {
      expect(name).toMatch(/^Round \d+, board \d+: .*Carlsen, Magnus/);
    }
    expect(await panelOverflow(page), "a player's games").toEqual([]);

    await games.first().click();
    await expect(page.getByTestId("wcc-game")).toHaveText("Carlsen, Magnus – Lodici, Lorenzo · 1-0");
    await page.getByRole("button", { name: "Back to the games" }).click();
    await expect(find).toHaveValue("carlsen"); // back to the same list
    await expect(games).toHaveCount(13);
  });

  test("World Blitz: the knockout after the Swiss, each game a round of its own", async ({ page }) => {
    await openPart(page, "World Blitz");
    await page.getByRole("button", { name: "World Blitz 2025 · Open" }).click();
    const rounds = page.getByRole("list", { name: "Rounds" });
    // FIDE's format since 2025: 19 Swiss rounds, then semi-finals and a final of four games each.
    await expect(rounds.getByRole("button")).toHaveCount(27);
    await rounds.getByRole("button", { name: "Final, game 4, 1 game" }).click();
    const boards = page.getByRole("list", { name: "Boards" });
    await expect(boards.getByRole("button")).toHaveCount(1);
    await expect(boards.getByRole("button")).toHaveAccessibleName(
      "Board 1: Abdusattorov, Nodirbek – Carlsen, Magnus, 0-1",
    );

    // Each part keeps its place: the matches and back.
    await page.getByRole("tab", { name: "Matches" }).click();
    await expect(page.getByRole("list", { name: "World Championship matches" })).toBeVisible();
    await page.getByRole("tab", { name: "World Blitz" }).click();
    await expect(page.getByTestId("swiss-round")).toHaveText("Final, game 4");
  });
});

// ---------------------------------------------------------------- Board vision

/** Opens a Board vision drill's page. */
async function openDrill(page: Page, title: string) {
  await openApp(page);
  await openLearnSection(page, "Board vision");
  await page.getByRole("list", { name: "Board vision drills" }).getByRole("button", { name: title }).click();
  await expect(page.getByTestId("vision-drill")).toHaveText(title);
}

/** Picks an option of a labelled setting (the radio itself is hidden under its label). */
async function choose(page: Page, group: string, label: string) {
  await page.getByRole("radiogroup", { name: group }).getByText(label, { exact: true }).click();
}

const prompt = async (page: Page) => (await page.getByTestId("vision-prompt").textContent()) ?? "";
const feedback = (page: Page) => page.getByTestId("vision-feedback");
const mark = (page: Page, kind: string) => page.locator(`[data-testid="board"] [data-mark="${kind}"]`);
const fileNo = (sq: string) => sq.charCodeAt(0) - 96;
const rankNo = (sq: string) => Number(sq[1]);
/** FIDE Laws Art. 2.1: h1 is light, so a square is dark when file + rank is even. */
const colourOf = (sq: string) => ((fileNo(sq) + rankNo(sq)) % 2 === 0 ? "dark" : "light");

/** The square of the one piece on the board (chessground keeps it on the element). */
async function pieceSquare(page: Page): Promise<string> {
  return page
    .locator('[data-testid="board"] piece:not(.ghost)')
    .evaluate((el) => (el as HTMLElement & { cgKey: string }).cgKey);
}

test.describe("learn: board vision", () => {
  test("every control on a drill page and every choice is at least 24 px each way", async ({ page }) => {
    await openDrill(page, "Piece distance");
    const sizes = (selector: string) => controlSizes(page, selector);
    const segments = await sizes(".mantine-SegmentedControl-label");
    expect(segments.length).toBeGreaterThan(10);
    for (const size of segments) expect(size).toBeGreaterThanOrEqual(24);
    await page.getByRole("button", { name: "Start" }).click();
    await expect(page.getByTestId("vision-prompt")).toBeVisible();
    const choices = await sizes('[data-testid="vision-prompt"] ~ * button, .mantine-ScrollArea-root button');
    expect(choices.length).toBeGreaterThanOrEqual(3);
    for (const size of choices) expect(size).toBeGreaterThanOrEqual(24);
  });

  test("find the square: a click on the right square goes on; a miss shows it, and clicking it goes on", async ({
    page,
  }) => {
    await openDrill(page, "Find the square");
    await choose(page, "Board seen from", "White");
    await page.getByRole("button", { name: "Start" }).click();
    await expect(page.getByTestId("vision-counter")).toHaveText("1 / 10");

    await clickSquare(page, await prompt(page));
    await expect(feedback(page)).toHaveAttribute("data-correct", "true");
    await expect(page.getByTestId("vision-counter")).toHaveText("2 / 10"); // on by itself

    const target = await prompt(page);
    const wrong = target === "a1" ? "h8" : "a1";
    await clickSquare(page, wrong);
    await expect(feedback(page)).toHaveAttribute("data-correct", "false");
    await expect(page.getByTestId("vision-sentence")).toContainText(`You clicked ${wrong}`);
    await expect(mark(page, "wrong")).toHaveAttribute("data-square", wrong);
    await expect(mark(page, "target")).toHaveAttribute("data-square", target);
    await clickSquare(page, target); // the right square, shown: on to the next question
    await expect(page.getByTestId("vision-counter")).toHaveText("3 / 10");
    await expect(page.getByTestId("vision-score")).toHaveText("1 of 2 right at the first try");
  });

  test("find the square from Black's side, then the session's results, progress and heat map", async ({
    page,
  }) => {
    await openDrill(page, "Find the square");
    await choose(page, "Board seen from", "Black");
    await page.getByRole("button", { name: "Start" }).click();
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    for (let i = 1; i <= 10; i++) {
      await expect(page.getByTestId("vision-counter")).toHaveText(`${i} / 10`);
      await clickSquare(page, await prompt(page));
      await expect(feedback(page)).toHaveAttribute("data-correct", "true");
      await page.keyboard.press("Enter"); // no need to wait for it to go on
      if (i < 10) await expect(feedback(page)).toHaveCount(0);
    }
    await expect(page.getByTestId("vision-result-score")).toHaveText("10 / 10");
    await expect(page.getByTestId("vision-saved")).toBeVisible();
    await expect(mark(page, "right")).toHaveCount(10);
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByTestId("vision-summary")).toContainText(
      "Your last 10 answers as Black: 100% right first time",
    );
    await expect(mark(page, "heat")).toHaveCount(10);
    await expect(page.getByRole("list", { name: "Last sessions" })).toContainText("10/10");
    await page.getByRole("button", { name: "Back to the drills" }).click();
    await expect(page.getByRole("button", { name: "Find the square" })).toContainText("10/10");
  });

  test("name the square: the marked square's name is picked by its number key", async ({ page }) => {
    await openDrill(page, "Name the square");
    await page.getByRole("button", { name: "Start" }).click();
    const target = (await mark(page, "target").getAttribute("data-square")) ?? "";
    const labels = await page
      .locator("[data-result], button")
      .filter({ hasText: /^[a-h][1-8]/ })
      .allTextContents();
    const place = labels.findIndex((l) => l.startsWith(target)) + 1;
    expect(place).toBeGreaterThan(0);
    // The right answer is marked on the board until the drill goes on by itself (0.7 s later): every
    // square marked right is noted from before the key, so a slow browser cannot miss it.
    await page.evaluate(() => {
      const seen: string[] = [];
      Object.assign(window, { rightMarks: seen });
      const note = () => {
        for (const el of document.querySelectorAll('[data-testid="board"] [data-mark="right"]'))
          seen.push(el.getAttribute("data-square") ?? "");
      };
      new MutationObserver(note).observe(document.body, { subtree: true, childList: true, attributes: true });
    });
    await page.keyboard.press(String(place));
    await expect(feedback(page)).toHaveAttribute("data-correct", "true");
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { rightMarks: string[] }).rightMarks))
      .toContain(target);
  });

  test("light or dark: the board stays covered until the answer (L or D)", async ({ page }) => {
    await openDrill(page, "Light or dark");
    await page.getByRole("button", { name: "Start" }).click();
    await expect(page.getByTestId("vision-cover")).toBeVisible();
    const square = await prompt(page);
    await page.keyboard.press(colourOf(square) === "light" ? "l" : "d");
    await expect(feedback(page)).toHaveAttribute("data-correct", "true");
    await expect(page.getByTestId("vision-cover")).toHaveCount(0);
    await expect(page.getByTestId("vision-counter")).toHaveText("2 / 10");
    const next = await prompt(page);
    await page.getByRole("button", { name: colourOf(next) === "light" ? /^Dark/ : /^Light/ }).click();
    await expect(page.getByTestId("vision-sentence")).toContainText(`${next} is ${colourOf(next)}:`);
  });

  test("piece moves: the move named is played by dragging or clicking; a wrong one goes back with an arrow", async ({
    page,
  }) => {
    await openDrill(page, "Piece moves");
    await choose(page, "Piece", "Knight");
    await choose(page, "Board seen from", "White");
    await page.getByRole("button", { name: "Start" }).click();
    const to = (await prompt(page)).slice(1); // "Nc3"
    await expect(page.getByTestId("vision-words")).toHaveText(`Knight to ${to}: play it on the board.`);
    await dragMove(page, await pieceSquare(page), to);
    await expect(feedback(page)).toHaveAttribute("data-correct", "true");
    await expect(page.getByTestId("vision-counter")).toHaveText("2 / 10");

    const from = await pieceSquare(page);
    const next = (await prompt(page)).slice(1);
    const wrong = ["a1", "h8", "a8"].find((sq) => sq !== next && sq !== from) as string;
    await clickMove(page, from, wrong);
    await expect(feedback(page)).toHaveAttribute("data-correct", "false");
    await expect(page.getByTestId("vision-sentence")).toContainText(`You moved to ${wrong},`);
    await expect.poll(() => pieceSquare(page)).toBe(from); // the piece went back
    await expect(page.locator('[data-testid="board"] svg.cg-shapes line')).toHaveCount(1);
  });

  test("every square it reaches: squares are clicked, then Check shows what was missed", async ({ page }) => {
    await openDrill(page, "Piece moves");
    await choose(page, "Mode", "Every square it reaches");
    await choose(page, "Piece", "Knight");
    await page.getByRole("button", { name: "Start" }).click();
    const from = await pieceSquare(page);
    // A knight's moves, counted here: one file and two ranks away, or two files and one rank.
    const reach: string[] = [];
    for (let f = 1; f <= 8; f++) {
      for (let r = 1; r <= 8; r++) {
        const [x, y] = [Math.abs(f - fileNo(from)), Math.abs(r - rankNo(from))];
        if ((x === 1 && y === 2) || (x === 2 && y === 1)) reach.push(`${String.fromCharCode(96 + f)}${r}`);
      }
    }
    const [left, ...rest] = reach;
    for (const sq of rest) await clickSquare(page, sq);
    await expect(mark(page, "picked")).toHaveCount(rest.length);
    await page.getByRole("button", { name: /^Check/ }).click();
    await expect(feedback(page)).toHaveAttribute("data-correct", "false");
    await expect(mark(page, "missed")).toHaveAttribute("data-square", left as string);
    await expect(page.getByTestId("vision-sentence")).toContainText(
      `You found ${rest.length} of ${reach.length} squares; missed ${left}`,
    );
  });

  test("diagonals: yes or no by key, and the marked diagonal named by its ends", async ({ page }) => {
    await openDrill(page, "Diagonals");
    await page.getByRole("button", { name: "Start" }).click();
    const [a, b] = (await page.getByTestId("vision-words").textContent())?.match(/[a-h][1-8]/g) ?? [];
    const same =
      Math.abs(fileNo(a as string) - fileNo(b as string)) ===
      Math.abs(rankNo(a as string) - rankNo(b as string));
    await page.keyboard.press(same ? "y" : "n");
    await expect(feedback(page)).toHaveAttribute("data-correct", "true");
    await page.getByRole("button", { name: "Stop the session" }).click();
    await page.getByRole("button", { name: "Done" }).click();

    await choose(page, "Mode", "Name the diagonal");
    await page.getByRole("button", { name: "Start" }).click();
    // The board draws the diagonal on its next frame: wait for it (a diagonal
    // has at least two squares) before reading its squares.
    await expect.poll(() => mark(page, "line").count()).toBeGreaterThanOrEqual(2);
    const squares = await mark(page, "line").evaluateAll((els) =>
      els.map((e) => e.getAttribute("data-square") ?? ""),
    );
    // Named by its ends, the left end (lower file) first.
    squares.sort();
    const name = `${squares[0]}–${squares.at(-1)}`;
    await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
    await expect(feedback(page)).toHaveAttribute("data-correct", "true");
  });

  test("piece distance: asked with the board covered; a wrong number shows the piece, a shortest route and the reason; a sprint counts down", async ({
    page,
  }) => {
    await openDrill(page, "Piece distance");
    await choose(page, "Piece", "Bishop");
    await choose(page, "Length", "30 s sprint");
    await page.getByRole("button", { name: "Start" }).click();
    await expect(page.getByTestId("vision-counter")).toHaveText(/^0:(30|29|28)$/);
    const [from, to] = (await page.getByTestId("vision-words").textContent())?.match(/[a-h][1-8]/g) ?? [];
    await expect(page.getByTestId("vision-prompt")).toHaveText(`Bishop ${from} → ${to}`);
    // Worked out without looking: the board is covered, with no piece and no marked square on it.
    await expect(page.getByTestId("vision-cover")).toBeVisible();
    await expect(page.locator('[data-testid="board"] piece:not(.ghost)')).toHaveCount(0);
    await expect(page.locator('[data-testid="board"] [data-mark]')).toHaveCount(0);
    // A bishop: never to the other colour, one move on a shared diagonal, else two.
    const answer =
      colourOf(from as string) !== colourOf(to as string)
        ? "never"
        : Math.abs(fileNo(from as string) - fileNo(to as string)) ===
            Math.abs(rankNo(from as string) - rankNo(to as string))
          ? "1"
          : "2";
    const wrong = answer === "1" ? "2" : "1";
    await page.keyboard.press(wrong);
    await expect(feedback(page)).toHaveAttribute("data-correct", "false");
    await expect(page.getByTestId("vision-sentence")).toContainText(from as string);
    await expect(page.getByTestId("vision-cover")).toHaveCount(0);
    expect(await pieceSquare(page)).toBe(from);
    await expect(page.locator(`[data-testid="board"] [data-mark="target"][data-square="${to}"]`)).toHaveCount(
      1,
    );
    await expect(page.locator('[data-testid="board"] svg.cg-shapes line')).toHaveCount(
      answer === "never" ? 0 : Number(answer),
    );
    await expect(page.getByRole("button", { name: /^Next/ })).toBeVisible();
  });
  test("Random draws the side for each question: the tag, strip and board follow it, and each new side flashes", async ({
    page,
  }) => {
    await openDrill(page, "Find the square");
    await expect(
      page.getByRole("radiogroup", { name: "Board seen from" }).getByLabel("Random"),
    ).toBeChecked();
    await page.getByRole("button", { name: "Start" }).click();
    const flash = page.getByTestId("vision-side-flash");
    // At the start the side is shown on the board, then it fades and goes.
    const first = await page.getByTestId("vision-side-tag").getAttribute("data-side");
    await expect(flash).toHaveAttribute("data-side", first as string);
    await expect(flash).toHaveCount(0, { timeout: 2500 });
    const sides: string[] = [];
    for (let i = 1; i <= 10; i++) {
      await expect(page.getByTestId("vision-counter")).toHaveText(`${i} / 10`);
      const side = (await page.getByTestId("vision-side-tag").getAttribute("data-side")) as string;
      const name = side === "white" ? "White" : "Black";
      await expect(page.getByTestId("vision-side-tag")).toHaveText(`Seen from ${name}`);
      await expect(page.getByTestId("vision-side-strip")).toHaveAttribute("data-side", side);
      await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", side);
      if (i > 1 && side !== sides.at(-1)) await expect(flash).toHaveText(`Seen from ${name}`);
      sides.push(side);
      await clickSquare(page, await prompt(page)); // clicks go through the flash to the board
      await expect(feedback(page)).toHaveAttribute("data-correct", "true");
      await page.keyboard.press("Enter");
    }
    expect(new Set(sides)).toEqual(new Set(["white", "black"]));
    await expect(page.getByTestId("vision-result-score")).toHaveText("10 / 10");
  });

  test("the side's flash fades, or with reduced motion is simply shown and then gone", async ({ page }) => {
    await openDrill(page, "Name the square");
    await choose(page, "Board seen from", "Black");
    await page.getByRole("button", { name: "Start" }).click();
    const flash = page.getByTestId("vision-side-flash");
    await expect(flash).toHaveText("Seen from Black");
    expect(await flash.evaluate((el) => getComputedStyle(el).animationName)).not.toBe("none");
    // The tag is there from the start, so the marked square's name can be read before choosing.
    await expect(page.getByTestId("vision-side-tag")).toHaveText("Seen from Black");
    await expect(flash).toHaveCount(0, { timeout: 2500 });

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.getByRole("button", { name: "Stop the session" }).click();
    await page.getByRole("button", { name: "Start" }).click();
    await expect(flash).toBeVisible();
    expect(await flash.evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
    await expect(flash).toHaveCount(0, { timeout: 2500 });
  });

  for (const [width, height, fontScale] of [
    [1280, 800, 1],
    [1366, 768, 1],
    [1440, 900, 1],
    [900, 600, 1], // the app's smallest window
    [1280, 800, 1.3], // a wider system font (the desktop app uses the system's), or larger text
  ] as const) {
    test(`nothing in the Board vision panel overflows its width at ${width}×${height}, text ×${fontScale}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript((scale) => {
        document.addEventListener("DOMContentLoaded", () => {
          document.documentElement.style.fontSize = `${16 * scale}px`;
        });
      }, fontScale);
      /** Elements reaching outside the panel, or cut off sideways inside it. */
      const overflowing = () => panelOverflow(page);
      await openApp(page);
      await openLearnSection(page, "Board vision");
      await expect(page.getByRole("list", { name: "Board vision drills" })).toBeVisible();
      expect(await overflowing(), "the list of drills").toEqual([]);
      await page.getByRole("button", { name: "Diagonals" }).click();
      expect(await overflowing(), "a drill page").toEqual([]);
      await choose(page, "Mode", "Name the diagonal");
      await page.getByRole("button", { name: "Start" }).click();
      await expect(page.getByTestId("vision-counter")).toBeVisible();
      expect(await overflowing(), "a question").toEqual([]);
      await page.keyboard.press("1");
      await expect(feedback(page)).toBeVisible();
      expect(await overflowing(), "an answer").toEqual([]);
      await page.getByRole("button", { name: "Stop the session" }).click();
      await expect(page.getByTestId("vision-results")).toBeVisible();
      expect(await overflowing(), "the results").toEqual([]);
      await page.getByRole("button", { name: "Back to the drill" }).first().click();
      await page.getByRole("button", { name: "Back to the drills" }).click();
      await page.getByRole("button", { name: "Piece moves" }).click();
      await choose(page, "Mode", "Every square it reaches");
      expect(await overflowing(), "the piece settings").toEqual([]);
    });
  }
});
