import { expect, type Locator, type Page } from "@playwright/test";

/** Centre of a square on screen, honouring the board's orientation. */
async function squareCenter(page: Page, square: string, within?: Locator): Promise<{ x: number; y: number }> {
  const board = (within ?? page).getByTestId("board");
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

/** Moves by clicking the piece, then its destination (on the board inside `within`, if given). */
export async function clickMove(page: Page, from: string, to: string, within?: Locator): Promise<void> {
  for (const square of [from, to]) {
    const { x, y } = await squareCenter(page, square, within);
    await page.mouse.click(x, y);
  }
}

/**
 * Plays moves like a person: after each one, waits until the app has recorded
 * it. (chessground reports a move about 1 ms after the mouse is released; a
 * test robot clicking faster than that would lose the next click, a human
 * cannot.) Against the computer its reply can be recorded before the first
 * look, so the list may have grown by more than the move played; the test
 * checks the moves themselves.
 */
export async function playMoves(page: Page, list: readonly (readonly [string, string])[]): Promise<void> {
  for (const [from, to] of list) {
    const before = (await moves(page)).length;
    await clickMove(page, from, to);
    await expect.poll(async () => (await moves(page)).length).toBeGreaterThanOrEqual(before + 1);
  }
}

/** Waits until the page has drawn two more frames. */
async function nextFrames(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}

/**
 * Moves by dragging the piece. chessground decides that a drag has started in
 * an animation frame (once the mouse has moved far enough); a person's drag
 * lasts many frames, but the robot's moves can all fit in one when the browser
 * is busy, and a release before that frame counts as a click. So frames are
 * let through while the piece is on its way, as they are for a person.
 */
export async function dragMove(page: Page, from: string, to: string): Promise<void> {
  await dragAlong(page, await squareCenter(page, from), await squareCenter(page, to));
}

/** Draws an arrow from one square to another with the right button (a circle: the same square twice). */
export async function drawArrow(page: Page, from: string, to: string): Promise<void> {
  await dragAlong(page, await squareCenter(page, from), await squareCenter(page, to), "right");
}

/** Drags a piece from a palette ("White king") onto a square, as a person does (frames let through as in `dragMove`). */
export async function dragFromPalette(page: Page, piece: string, square: string): Promise<void> {
  const source = await page.getByRole("button", { name: piece, exact: true }).boundingBox();
  if (!source) throw new Error(`no ${piece} in the palettes`);
  await dragAlong(
    page,
    { x: source.x + source.width / 2, y: source.y + source.height / 2 },
    await squareCenter(page, square),
  );
}

/** Drags the piece on `square` off the board, onto the lower part of `onto` (a panel beside the board). */
export async function dragOffBoard(page: Page, square: string, onto: Locator): Promise<void> {
  const away = await onto.boundingBox();
  if (!away) throw new Error("nothing to drag the piece onto");
  await dragAlong(page, await squareCenter(page, square), {
    x: away.x + away.width / 2,
    y: away.y + away.height - 40,
  });
}

/** A drag from one point to another, with frames let through on the way (see `dragMove`). */
async function dragAlong(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  button: "left" | "right" = "left",
): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button });
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await nextFrames(page);
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await nextFrames(page);
  await page.mouse.up({ button });
}

/** The moves currently shown in the move list, in order. */
export async function moves(page: Page): Promise<string[]> {
  const list = page.getByRole("list", { name: "Moves" });
  if ((await list.count()) === 0) return [];
  return list
    .locator("[data-ply]")
    .evaluateAll((nodes) => nodes.map((el) => el.getAttribute("aria-label") ?? el.textContent ?? ""));
}

/**
 * The pieces on the board as the first part of a FEN ("r6k/pp2r2p/…"), read
 * from chessground's pieces (a captured piece fading away is not counted); the board inside
 * `within`, if given.
 */
export async function boardPlacement(page: Page, within?: Locator): Promise<string> {
  const pieces = (within ?? page).locator('[data-testid="board"] cg-board piece:not(.ghost):not(.fading)');
  return pieces.evaluateAll((els) => {
    const letters: Record<string, string> = {
      king: "k",
      queen: "q",
      rook: "r",
      bishop: "b",
      knight: "n",
      pawn: "p",
    };
    const at = new Map<string, string>();
    for (const el of els as (HTMLElement & { cgKey: string })[]) {
      const role = Object.keys(letters).find((r) => el.classList.contains(r));
      if (!role) continue;
      const letter = letters[role] as string;
      at.set(el.cgKey, el.classList.contains("white") ? letter.toUpperCase() : letter);
    }
    const ranks: string[] = [];
    for (let rank = 8; rank >= 1; rank--) {
      let row = "";
      let empty = 0;
      for (const file of "abcdefgh") {
        const piece = at.get(`${file}${rank}`);
        if (!piece) {
          empty++;
          continue;
        }
        row += `${empty || ""}${piece}`;
        empty = 0;
      }
      ranks.push(`${row}${empty || ""}`);
    }
    return ranks.join("/");
  });
}

/** The squares chessground marks with `className` ("marked", "last-move", "check"), visible ones only. */
export async function squaresMarked(page: Page, className: string): Promise<string[]> {
  const keys = await page
    .locator(`[data-testid="board"] square.${className}`)
    .filter({ visible: true })
    .evaluateAll((els) => (els as (HTMLElement & { cgKey: string })[]).map((e) => e.cgKey));
  return keys.sort();
}

/**
 * What is wrong with the editor board's piece rows and buttons (the puzzle editor's, a session's)
 * at this window size. Measure the buttons and the drawn board itself, since both
 * can differ in size from the rows and frame around them.
 */
export async function editorBoardProblems(page: Page): Promise<string[]> {
  // Chessground resizes its drawing in response to a change of the board's frame.
  await nextFrames(page);
  return page.evaluate(() => {
    const board = document.querySelector('[data-testid="board"]')?.getBoundingClientRect();
    const drawn = document.querySelector('[data-testid="board"] cg-board')?.getBoundingClientRect();
    const buttons = [
      ...document.querySelectorAll<HTMLElement>(
        '[aria-label$=" pieces"] > button, [data-testid="editor-tools"] button',
      ),
    ];
    const pieces = buttons.filter((b) => b.hasAttribute("data-piece"));
    const top = pieces.at(0)?.getBoundingClientRect();
    const bottom = pieces.at(-1)?.getBoundingClientRect();
    if (!board || !drawn || !top || !bottom || pieces.length !== 12)
      return ["missing board or piece buttons"];
    const above = drawn.top - top.bottom;
    const below = bottom.top - drawn.bottom;
    const problems: string[] = [];
    // The design leaves 8px on both sides, allowing 1px for rounding.
    if (Math.min(above, below) < 7 || Math.abs(above - below) > 1)
      problems.push(`uneven or missing gaps: ${above} above, ${below} below`);
    for (const b of buttons) {
      const name = b.getAttribute("aria-label") ?? b.textContent ?? "?";
      const box = b.getBoundingClientRect();
      const label = b.querySelector<HTMLElement>(".mantine-Button-label");
      if (box.left < board.left - 1 || box.right > board.right + 1) problems.push(`past the board: ${name}`);
      if (label && label.scrollWidth > label.clientWidth + 1) problems.push(`cut: ${name}`);
      if (!b.hasAttribute("data-piece")) continue;
      const icon = b.querySelector("piece")?.getBoundingClientRect();
      if (Math.abs(box.width - box.height) > 1) problems.push(`not square: ${name}`);
      if (
        !icon?.width ||
        Math.abs(icon.width - icon.height) > 1 ||
        Math.abs(icon.left + icon.right - box.left - box.right) > 2 ||
        Math.abs(icon.top + icon.bottom - box.top - box.bottom) > 2
      )
        problems.push(`cropped or off-centre: ${name}`);
    }
    return problems;
  });
}

/**
 * The letters and numbers at the board's edge that are not wholly in their own file or rank, or
 * cannot be told from their square: White's side has a on the left and 1 at the bottom, a1 is dark.
 */
export async function coordinateProblems(page: Page): Promise<string[]> {
  return page.getByTestId("board").evaluate((board) => {
    const flipped = board.getAttribute("data-orientation") === "black";
    const drawn = board.querySelector("cg-board")?.getBoundingClientRect() as DOMRect;
    const side = drawn.width / 8;
    const luminance = (rgb: number[]) =>
      rgb
        .map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4))
        .reduce((sum, c, i) => sum + c * ([0.2126, 0.7152, 0.0722][i] as number), 0);
    const problems: string[] = [];
    const labels = [...board.querySelectorAll<HTMLElement>("coord")];
    if (labels.length !== 16) problems.push(`${labels.length} letters and numbers, not 16`);
    for (const label of labels) {
      const name = label.textContent ?? "";
      const file = "abcdefgh".indexOf(name);
      const col = file < 0 ? 0 : flipped ? 7 - file : file;
      const row = file >= 0 ? 7 : flipped ? Number(name) - 1 : 8 - Number(name);
      const text = document.createRange();
      text.selectNodeContents(label);
      const at = text.getBoundingClientRect();
      const x = at.left - drawn.left - col * side;
      // The middle of the line: its height is the browser's own, the letter in it about 7px high.
      const y = at.top + at.height / 2 - drawn.top - row * side;
      if (x < 0 || x + at.width > side || y < 3.5 || y > side - 3.5) problems.push(`${name} is outside`);
      // The board's two colours (chessground.brown.css: cream, and a fifth darker), and the label's as seen on them.
      const square = (col + row) % 2 ? [192, 174, 145] : [240, 217, 181];
      const [r = 0, g = 0, b = 0, alpha = 1] = (getComputedStyle(label).color.match(/[\d.]+/g) ?? []).map(
        Number,
      );
      const seen = alpha * Number(getComputedStyle(label.parentElement as Element).opacity);
      const ink = [r, g, b].map((c, i) => c * seen + (square[i] as number) * (1 - seen));
      const [light, dark] = [luminance(square), luminance(ink)].sort((a, c) => c - a) as [number, number];
      const contrast = (light + 0.05) / (dark + 0.05);
      if (contrast < 1.5) problems.push(`${name} is hardly seen (${contrast.toFixed(1)} to 1)`);
    }
    return problems;
  });
}

/** The green arrows on the board (the hint's second step). */
export const greenArrows = (page: Page) =>
  page.locator('[data-testid="board"] svg.cg-shapes line[stroke="#15781B"]');

export async function expectMoves(page: Page, expected: string[]): Promise<void> {
  await expect.poll(() => moves(page)).toEqual(expected);
}

/** Opens the app and waits until the engine handshake has finished. */
export async function openApp(page: Page, path = "/"): Promise<void> {
  await page.goto(path);
  await expect(page.getByTestId("engine-status")).toHaveText("Stockfish 19 ready");
}

/** WebKit can report the Load button as stable during the opening slide.
 * The dialog fades in with that slide. Wait before filling its autosizing field. */
export async function openAnalysisLoadDialog(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Load" }).click();
  const dialog = page.getByRole("dialog", { name: "Load a position or game" });
  await expect(dialog).toHaveCSS("opacity", "1");
  return dialog;
}

/**
 * At a first start (`?firstrun=1`) your name is asked before anything else
 * (settings/NameAsk.tsx): Skip, or `name` typed and saved.
 */
export async function answerNameQuestion(page: Page, name?: string): Promise<void> {
  const ask = page.getByTestId("name-ask");
  if (name === undefined) await ask.getByRole("button", { name: "Skip" }).click();
  else {
    await ask.getByRole("textbox").fill(name);
    await ask.getByRole("button", { name: "Save" }).click();
  }
  await expect(ask).toHaveCount(0);
}

/** Test hook (e2e build only): start from a FEN position. */
export async function setPosition(page: Page, fen: string): Promise<void> {
  await page.evaluate(
    (f) => (window as unknown as { __eighthRankE2e: { setFen(f: string): void } }).__eighthRankE2e.setFen(f),
    fen,
  );
}

/**
 * Opens Learn in the menu, then one of its sections there ("Board vision"),
 * and waits until it is the page shown.
 */
export async function openLearnSection(page: Page, section: string): Promise<void> {
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("link", { name: "Learn", exact: true }).click();
  // The sections unfold under Learn; the click waits until this one can be clicked.
  const link = nav.getByRole("link", { name: section, exact: true });
  await link.click();
  await expect(link).toHaveAttribute("aria-current", "page");
}

/**
 * Elements in the Learn panel reaching outside it sideways, or cut off
 * sideways inside it (empty when everything fits).
 */
export async function panelOverflow(page: Page): Promise<string[]> {
  return page.getByTestId("learn-panel").evaluate((panel) => {
    const box = panel.getBoundingClientRect();
    const out: string[] = [];
    for (const el of panel.querySelectorAll<HTMLElement>("*")) {
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || style.visibility === "hidden" || style.opacity === "0") continue;
      if (el.closest(".mantine-ScrollArea-scrollbar")) continue; // the panel's own scroll bar
      const name = `${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} "${el.textContent?.slice(0, 30)}"`;
      if (r.right > box.right + 0.5 || r.left < box.left - 0.5)
        out.push(`${name} spans ${r.left}–${r.right}`);
      if (style.overflowX !== "visible" && el.scrollWidth > el.clientWidth + 1)
        out.push(`${name} is cut off`);
    }
    return out;
  });
}

/** The smallest of width and height of every element matching `selector`, in CSS pixels. */
export async function controlSizes(page: Page, selector: string): Promise<number[]> {
  return page.locator(selector).evaluateAll((els) =>
    els.map((e) => {
      const r = e.getBoundingClientRect();
      return Math.min(r.width, r.height);
    }),
  );
}

/**
 * After a game against the computer in which you moved, the review opens by
 * itself (the default): waits until it has looked at the game, then closes it.
 * Returns what it said when it found nothing.
 */
export async function closeReview(page: Page): Promise<void> {
  const review = page.getByRole("dialog", { name: "Review of your game" });
  await expect(review.getByTestId("game-review")).not.toHaveAttribute("data-phase", "analysing");
  // Clicked once it has finished growing in: a click while it still moves can go to neither element
  // (a starved WebKit on CI, run 50367105881: the review stayed open).
  await expect(review).toHaveCSS("opacity", "1");
  await review.getByRole("button", { name: /^(Close|Not now)$/ }).click();
  await expect(review).toHaveCount(0);
}

/**
 * Maia draws its move by chance (src/features/play/maia.ts): every draw is now the likeliest one.
 * The numbers still differ from each other, as the page's ids are made of them.
 */
export async function likeliestDraws(page: Page): Promise<void> {
  await page.addInitScript(() => {
    let n = 0;
    Math.random = () => ++n * 1e-9;
  });
}

/**
 * The test ids whose middle a press would not reach while a notice shows. The page is read in one go,
 * at the moment there is a notice: a notice goes by itself, and a slow machine may need a second for a click.
 */
export async function unreachableUnderNotice(page: Page, testIds: string[]): Promise<string[]> {
  const seen = await page.waitForFunction((ids) => {
    if (!document.querySelector('[role="alert"]')) return null;
    return {
      unreachable: ids.filter((id) => {
        const button = document.querySelector(`[data-testid="${id}"]`);
        const box = button?.getBoundingClientRect();
        return (
          !box || !button?.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
        );
      }),
    };
  }, testIds);
  return ((await seen.jsonValue()) as { unreachable: string[] }).unreachable;
}
