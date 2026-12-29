// Several online boards at once (docs/online-multi-game-plan.md §15): one main board, the only one a
// move can be made on, and the others small and read-only in a rail (cards, or a drop-down, in
// smaller windows). Rust's side is stood in for by src/test/e2e/onlineMock.ts, which runs several
// games at once; its hooks act on the game `select` picks (by the order the boards were made).
import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./fixtures";
import { boardPlacement, clickMove, clickSquare, moves, openApp } from "./helpers";

type Hooks = NonNullable<Window["__eighthRankE2e"]>["online"];

/** Plays a friend (or the network) on game `n` through the mock's hooks. */
async function on<K extends keyof Hooks>(page: Page, n: number, name: K, ...args: Parameters<Hooks[K]>) {
  await page.evaluate(
    ([board, hook, a]) => {
      const hooks = window.__eighthRankE2e?.online as unknown as Record<string, (...x: unknown[]) => unknown>;
      hooks.select?.(board);
      hooks[hook as string]?.(...(a as unknown[]));
    },
    [n, name, args] as const,
  );
}

const ids = (page: Page) => page.evaluate(() => window.__eighthRankE2e?.online.ids() ?? []);
const sends = (page: Page) => page.evaluate(() => window.__eighthRankE2e?.online.sends() ?? []);
const chimes = (page: Page) =>
  page.evaluate(
    () => (window.__eighthRankE2e?.soundsPlayed() ?? []).filter((s) => s.kind === "chime").length,
  );
const mainName = (page: Page) => page.getByTestId("online-board-name");
const thumb = (page: Page, name: string) =>
  page.getByTestId("online-thumbnail").filter({ has: page.getByText(name, { exact: true }) });
const badge = (page: Page) => page.getByTestId("nav-online-your-move");
const copied = (page: Page) => page.evaluate(() => window.__eighthRankE2e?.copied() ?? []);

/** Waits until `el` has stopped moving (a notice slides in, a list pops open). */
async function still(el: Locator): Promise<void> {
  let last = "";
  await expect
    .poll(
      async () => {
        const box = JSON.stringify(await el.boundingBox());
        const same = box === last;
        last = box;
        return same;
      },
      { intervals: [100] },
    )
    .toBe(true);
}

/**
 * What `el` covers that it must not: the board being played (the chessboard, both clocks and the
 * line saying whose move it is), or anything outside the window.
 */
async function covers(page: Page, el: Locator): Promise<string[]> {
  const box = await el.boundingBox();
  const size = page.viewportSize();
  if (!box || !size) return ["not shown"];
  const out: string[] = [];
  if (box.x < -1 || box.y < -1 || box.x + box.width > size.width + 1 || box.y + box.height > size.height + 1)
    out.push("outside the window");
  const game = page.getByTestId("online-game");
  for (const id of ["board-above", "board", "board-below", "game-status"]) {
    const part = await game.getByTestId(id).first().boundingBox();
    if (
      part &&
      box.x < part.x + part.width - 1 &&
      part.x < box.x + box.width - 1 &&
      box.y < part.y + part.height - 1 &&
      part.y < box.y + box.height - 1
    )
      out.push(`over the board being played (${id})`);
  }
  return out;
}

/** Opens Create or Join: Play a friend online with no board, Add board from the boards. */
async function openNewBoard(page: Page): Promise<Locator> {
  const button = page.getByTestId("online-new-board").or(page.getByTestId("online-open"));
  await button.first().click();
  const dialog = page.getByRole("dialog", { name: /^Play a friend online/ });
  await expect(dialog.getByText("Create a game", { exact: true })).toBeVisible();
  // Clicked into once it has finished growing in. A starved WebKit can call a label still while the
  // dialog's opening transition has not moved on; the next frame moves it between the press and the
  // release, and the click goes to neither (CI run 50393667620: Black was never chosen).
  await expect(dialog).toHaveCSS("opacity", "1");
  return dialog;
}

/** Makes a board (you play `color`, 5+3) that the friend joins: it opens as the main board. */
async function makeBoard(page: Page, name: string, color: "White" | "Black"): Promise<void> {
  const dialog = await openNewBoard(page);
  await dialog.getByText(color, { exact: true }).click();
  await expect(dialog.getByRole("radio", { name: color, exact: true })).toBeChecked();
  const box = dialog.getByRole("textbox", { name: "Game name (optional)" });
  if (await box.count()) await box.fill(name);
  await dialog.getByRole("button", { name: "Create game" }).click();
  await expect(dialog.getByTestId("online-code-text")).toBeVisible();
  const n = (await ids(page)).length;
  await on(page, n, "friendJoins");
  await expect(dialog).toBeHidden();
  // The first board keeps its default name (the code's first group) until renamed.
  if (n === 1) await rename(page, name);
  await expect(mainName(page)).toHaveText(name);
}

/** Renames the main board with its pencil. */
async function rename(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name: "Rename this board" }).click();
  const modal = page.getByRole("dialog", { name: "Rename this board" });
  await expect(modal).toHaveCSS("opacity", "1");
  await modal.getByRole("textbox").fill(name);
  await modal.getByRole("button", { name: "Save" }).click();
  await expect(modal).toBeHidden();
}

/** Three boards: Rahul 2 and Mira (you Black: the friend moves first), then Tuesday (you White, main). */
async function threeBoards(page: Page): Promise<void> {
  await makeBoard(page, "Rahul 2", "Black");
  await makeBoard(page, "Mira", "Black");
  await makeBoard(page, "Tuesday", "White");
}

/** Anything that sticks out of the window sideways, or overlaps the rail / cards / main board. */
async function layoutProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > doc.clientWidth + 1) out.push(`the page scrolls sideways (${doc.scrollWidth})`);
    const boxes = [
      '[data-testid="online-rail"]',
      '[data-testid="online-cards"]',
      '[data-testid="online-menu"]',
    ]
      .map((sel) => document.querySelector(sel)?.getBoundingClientRect())
      .filter((r): r is DOMRect => Boolean(r));
    const main = document.querySelector('[data-testid="online-game"]')?.getBoundingClientRect();
    for (const r of boxes) {
      if (
        main &&
        r.left < main.right - 1 &&
        main.left < r.right - 1 &&
        r.top < main.bottom - 1 &&
        main.top < r.bottom - 1
      )
        out.push("the other boards overlap the main board");
      if (r.right > window.innerWidth + 1) out.push("the other boards stick out of the window");
    }
    for (const el of document.querySelectorAll<HTMLElement>(
      '[data-testid="online-thumbnail"] *, [data-testid="play-panel"] [data-testid="players"] *',
    )) {
      const style = getComputedStyle(el);
      if (style.overflowX !== "visible" && el.scrollWidth > el.clientWidth + 1 && !el.closest("cg-container"))
        out.push(`cut off: "${el.textContent?.slice(0, 30)}"`);
    }
    return out;
  });
}

test.describe("several boards", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("three boards: moves on the main one; friends move on the others, their boards update and chime; the badge counts your moves", async ({
    page,
  }) => {
    await openApp(page);
    await threeBoards(page);
    // One board: no rail. From the second on, the others show small, in the order they were made.
    await expect(page.getByTestId("online-rail").getByTestId("online-thumbnail")).toHaveCount(2);
    await expect(page.getByTestId("online-thumbnail").nth(0)).toContainText("Rahul 2");
    await expect(page.getByTestId("online-thumbnail").nth(1)).toContainText("Mira");
    // Tuesday (White) waits for your move; on the others it is the friend's move.
    await expect(badge(page)).toHaveText("1");
    await expect(thumb(page, "Rahul 2").getByTestId("online-thumbnail-state")).toHaveText("Friend's move");

    // The friend moves on Rahul 2: its small board shows it, a chime, Your move with the green ring.
    await on(page, 1, "friendMove", "e2e4");
    // The ring glows, and keeps glowing while the game waits for you (#30).
    const glow = (name: string) =>
      thumb(page, name).evaluate((el) => {
        const c = getComputedStyle(el);
        return { animation: c.animationName, times: c.animationIterationCount, shadow: c.boxShadow };
      });
    await expect(thumb(page, "Rahul 2")).toHaveAttribute("data-your-move");
    expect(await glow("Rahul 2")).toMatchObject({
      animation: expect.stringMatching(/yourMoveGlow/),
      times: "infinite",
    });
    await expect(thumb(page, "Rahul 2").getByTestId("mini-board")).toHaveAttribute("data-fen", /4P3/);
    await expect(thumb(page, "Rahul 2").getByTestId("online-thumbnail-state")).toHaveText("Your move");
    await expect(thumb(page, "Rahul 2")).toHaveAttribute("data-your-move");
    await expect.poll(() => chimes(page)).toBe(1);
    await expect(badge(page)).toHaveText("2");

    // A move on the main board: its own sounds, no chime; the main board never changes by itself.
    await clickMove(page, "e2", "e4");
    await expect.poll(() => moves(page)).toEqual(["e4"]);
    await expect(badge(page)).toHaveText("1");
    // With reduced motion the glow is as strong, and still.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await on(page, 2, "friendMove", "d2d4");
    await expect(thumb(page, "Mira").getByTestId("online-thumbnail-state")).toHaveText("Your move");
    await expect(thumb(page, "Mira")).toHaveAttribute("data-your-move");
    const still = await glow("Mira");
    expect(still.animation).toBe("none");
    expect(still.shadow).toMatch(/0px 0px 12px 4px/); // the still glow's outer light
    await on(page, 3, "friendMove", "e7e5");
    await expect.poll(() => moves(page)).toEqual(["e4", "e5"]);
    await expect(mainName(page)).toHaveText("Tuesday");
    await expect.poll(() => chimes(page)).toBe(2);
    await expect(badge(page)).toHaveText("3");
    // Each move went to its own game.
    const [, , tuesday] = await ids(page);
    expect((await sends(page)).map((s) => [s.game, s.message.type])).toEqual([[tuesday, "move"]]);
    expect(await layoutProblems(page)).toEqual([]);
  });
});

test.describe("switching boards", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("by a click (no Next: your move button, #30); a finished board stays until closed, then the next one is main", async ({
    page,
  }) => {
    await openApp(page);
    await threeBoards(page);
    await expect(page.getByTestId("online-next-your-move")).toHaveCount(0);
    await on(page, 1, "friendMove", "e2e4");
    await on(page, 2, "friendMove", "d2d4");
    // A click on a small board that waits for you makes it the main board.
    await thumb(page, "Rahul 2").click();
    await expect(mainName(page)).toHaveText("Rahul 2");
    await expect.poll(() => moves(page)).toEqual(["e4"]);
    await thumb(page, "Mira").click();
    await expect(mainName(page)).toHaveText("Mira");
    // A click anywhere on a small board makes it the main board; the rail keeps the order made.
    await thumb(page, "Tuesday").click();
    await expect(mainName(page)).toHaveText("Tuesday");
    await expect(page.getByTestId("online-thumbnail")).toHaveText([/Rahul 2/, /Mira/]);

    // Rahul 2's friend resigns: its board stays, with the result, until it is closed.
    await on(page, 1, "friendResigns");
    await expect(thumb(page, "Rahul 2").getByTestId("online-thumbnail-state")).toHaveText("You won");
    await expect(mainName(page)).toHaveText("Tuesday");
    await thumb(page, "Rahul 2").click();
    await expect(page.getByTestId("online-result")).toContainText("You won!");
    // Closing the main board makes the next one (in order) the main one.
    await page.getByTestId("play-panel").getByRole("button", { name: "Leave" }).click();
    await expect(mainName(page)).toHaveText("Mira");
    await expect(page.getByTestId("online-thumbnail")).toHaveText([/Tuesday/]);
  });

  test("a name only this computer knows: renamed at once on the board and its thumbnail; empty goes back to the code's group", async ({
    page,
  }) => {
    await openApp(page);
    await makeBoard(page, "Rahul 2", "White");
    await makeBoard(page, "Mira", "White");
    await thumb(page, "Rahul 2").click();
    await rename(page, "Tuesday blitz");
    await expect(mainName(page)).toHaveText("Tuesday blitz");
    await thumb(page, "Mira").click();
    await expect(thumb(page, "Tuesday blitz")).toBeVisible();
    await rename(page, "");
    await expect(mainName(page)).toHaveText(/^[0-9A-Z]{4}$/);
  });

  test("Done keeps a code waiting in the list at the top right; the main board stays; when the friend comes it starts where it is, said for a few seconds", async ({
    page,
  }) => {
    await page.clock.install();
    await openApp(page);
    await makeBoard(page, "Rahul 2", "White");
    const dialog = await openNewBoard(page);
    await dialog.getByRole("textbox", { name: "Game name (optional)" }).fill("Mira");
    await dialog.getByRole("button", { name: "Create game" }).click();
    const code = (await dialog.getByTestId("online-code-text").textContent()) ?? "";
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toBeHidden();
    await expect(mainName(page)).toHaveText("Rahul 2");
    // Not a small board: a pill at the top right, which opens the list.
    await expect(page.getByTestId("online-thumbnail")).toHaveCount(0);
    const pill = page.getByTestId("online-waiting-codes");
    await expect(pill).toHaveText("1 waiting");
    await pill.click();
    const row = (name: string) => page.getByTestId("online-waiting-code").filter({ hasText: name });
    await expect(row("Mira")).toContainText(code);
    await expect(row("Mira")).toContainText("30 min left");
    await page.clock.fastForward(61_000);
    await expect(row("Mira")).toContainText("29 min left");
    await row("Mira").getByRole("button", { name: "Copy" }).click();
    await expect(row("Mira").getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await copied(page)).toEqual([code]);
    await pill.click();
    await expect(page.getByTestId("online-waiting-list")).toBeHidden();
    // A second code, copied in the window: the window gets out of the way (there is a board to go back to).
    const second = await openNewBoard(page);
    await second.getByRole("textbox", { name: "Game name (optional)" }).fill("Tuesday");
    await second.getByRole("button", { name: "Create game" }).click();
    await second.getByRole("button", { name: "Copy" }).click();
    await expect(second).toBeHidden();
    await expect(pill).toHaveText("2 waiting");
    expect((await copied(page)).length).toBe(2);
    // Mira's friend comes: said for a few seconds at the top right, never over the board being played.
    await on(page, 2, "friendJoins");
    const notice = page.locator(".mantine-Notification-root").filter({ hasText: "Your friend joined Mira." });
    await expect(notice).toBeVisible();
    // You play White there (the colour last chosen): your move, on a board that stays small.
    await expect(thumb(page, "Mira").getByTestId("online-thumbnail-state")).toHaveText("Your move");
    await expect(mainName(page)).toHaveText("Rahul 2");
    await expect(pill).toHaveText("1 waiting");
    await still(notice);
    expect(await covers(page, notice)).toEqual([]);
    await expect(notice).toBeHidden({ timeout: 8_000 });
    // From the keyboard: the list takes the focus, Esc gives it back to the pill.
    await pill.focus();
    await page.keyboard.press("Enter");
    await expect(row("Tuesday").getByRole("button", { name: "Copy" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("online-waiting-list")).toBeHidden();
    await expect(pill).toBeFocused();
    // Cancel gives the other code up: nothing waits any more.
    await page.keyboard.press("Enter");
    await expect(row("Tuesday").getByRole("button", { name: "Copy" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(row("Tuesday").getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(pill).toHaveCount(0);
    expect((await page.evaluate(() => window.__eighthRankE2e?.online.calls() ?? {})).leave).toBe(1);
    await expect(page.getByTestId("online-thumbnail")).toHaveCount(1);
  });

  test("a promotion choice open on the main board is dropped when another board is picked; nothing is sent", async ({
    page,
  }) => {
    await openApp(page);
    await makeBoard(page, "Mira", "White");
    await makeBoard(page, "Rahul 2", "White");
    // 1. e4 d5 2. exd5 c6 3. dxc6 Nf6 4. cxb7 Nbd7: b7-b8 promotes.
    for (const [mine, theirs] of [
      ["e2e4", "d7d5"],
      ["e4d5", "c7c6"],
      ["d5c6", "g8f6"],
      ["c6b7", "b8d7"],
    ] as const) {
      const before = (await moves(page)).length;
      await clickMove(page, mine.slice(0, 2), mine.slice(2, 4));
      await expect.poll(async () => (await moves(page)).length).toBe(before + 1);
      await on(page, 2, "friendMove", theirs);
      await expect.poll(async () => (await moves(page)).length).toBe(before + 2);
    }
    const sent = (await sends(page)).length;
    await clickMove(page, "b7", "b8");
    const choice = page.getByRole("dialog", { name: "Promote pawn to…" });
    await expect(choice).toBeVisible();
    // A click on Mira's small board: the choice is over everything, so this click closes it (no move)…
    const box = await thumb(page, "Mira").boundingBox();
    if (!box) throw new Error("no small board");
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(choice).toBeHidden();
    await expect(mainName(page)).toHaveText("Rahul 2");
    // …and the next one picks the board.
    await thumb(page, "Mira").click();
    await expect(mainName(page)).toHaveText("Mira");
    // Back on Rahul 2: no choice open, the pawn still on b7, nothing sent.
    await thumb(page, "Rahul 2").click();
    await expect(page.getByRole("dialog", { name: "Promote pawn to…" })).toHaveCount(0);
    expect(await moves(page)).toHaveLength(8);
    expect((await sends(page)).length).toBe(sent);
    // The board takes moves again: b8 is promoted after a fresh choice.
    await clickMove(page, "b7", "b8");
    await choice.getByRole("button", { name: "Promote to queen" }).click();
    await expect.poll(() => moves(page)).toHaveLength(9);
  });

  test("a move released just before another board is picked goes to the board it was made on", async ({
    page,
  }) => {
    await page.clock.install();
    await openApp(page);
    await makeBoard(page, "Mira", "White");
    await makeBoard(page, "Rahul 2", "White");
    const [mira, rahul] = await ids(page);
    // The board reports a move about a millisecond after the release: the clock stops in between.
    const now = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(now + 1000);
    await clickMove(page, "e2", "e4");
    await thumb(page, "Mira").click();
    await page.clock.runFor(5);
    await page.clock.resume();
    await expect(mainName(page)).toHaveText("Mira");
    await expect.poll(async () => (await sends(page)).map((s) => s.game)).toEqual([rahul]);
    expect(rahul).not.toBe(mira);
    await expect(thumb(page, "Rahul 2").getByTestId("mini-board")).toHaveAttribute("data-fen", /4P3/);
    expect(await moves(page)).toEqual([]);
  });
});

test.describe("the friend's name (0.8.4)", () => {
  /** 20 characters: the longest a name can be. */
  const LONG = "Bartholomew Fitzgera";

  test("the longest name fits: a small board grows no taller, only the name is shortened (its state on one line, its clock whole); a tile's state shortens with … beside the board's name", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openApp(page);
    // A long board name too: on a tile the two names share one line.
    const BOARD = "Saturday blitz club";
    await makeBoard(page, "Rahul 2", "Black");
    await makeBoard(page, BOARD, "Black");
    await makeBoard(page, "Tuesday", "White");
    const small = thumb(page, BOARD);
    const height = (await small.boundingBox())?.height;
    await on(page, 2, "friendNamed", LONG);
    await expect(small).toHaveAttribute("aria-label", new RegExp(`${LONG}'s move`));
    // "Friend's move" takes two lines here; the long name's state takes one.
    expect((await small.boundingBox())?.height).toBeLessThanOrEqual(height ?? 0);
    const lines = await small.evaluate((el) => {
      const state = el.querySelector('[data-testid="online-thumbnail-state"]') as HTMLElement;
      const clock = el.querySelectorAll<HTMLElement>('[data-testid="online-thumbnail-clock"]')[1];
      const lineHeight = Number.parseFloat(getComputedStyle(state).lineHeight);
      // The words after the name, inside the state's line (only the name is shortened).
      const rests = [state, clock].map((line) => {
        const rest = line?.lastElementChild?.lastElementChild?.getBoundingClientRect();
        return Boolean(
          rest && line && rest.width > 0 && rest.right <= line.getBoundingClientRect().right + 1,
        );
      });
      return {
        stateOneLine: state.getBoundingClientRect().height < 1.5 * lineHeight,
        restsWhole: rests,
        clockText: clock?.textContent ?? "",
        clockWhole: clock ? clock.scrollWidth <= clock.clientWidth + 1 : false,
      };
    });
    expect(lines).toEqual({
      stateOneLine: true,
      restsWhole: [true, true],
      clockText: expect.stringMatching(new RegExp(`^${LONG} \\d+:\\d\\d$`)),
      clockWhole: true,
    });

    await page.getByTestId("online-view-switch").getByText("Parallel view", { exact: true }).click();
    const tile = page
      .getByTestId("online-tile")
      .filter({ has: page.getByTestId("online-tile-name").and(page.getByText(BOARD, { exact: true })) });
    const grid = page.getByTestId("online-parallel-grid");
    // With room to spare (1440), and at 1000 once the boards are at their smallest (256 px), where
    // the line is tightest: the state never pushes out the menu, the board's name keeps at least a
    // fifth of the line, only the friend's name is shortened (with …), and the state's title has the
    // whole words.
    for (const [width, boardSize] of [
      [1440, null],
      [1000, "256px"],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      if (boardSize)
        await expect
          .poll(() => grid.evaluate((g) => (g as HTMLElement).style.getPropertyValue("--tile-board")))
          .toBe(boardSize);
      await expect
        .poll(() =>
          tile.evaluate((el) => {
            const box = el.getBoundingClientRect();
            const name = el.querySelector('[data-testid="online-tile-name"]')?.getBoundingClientRect();
            const state = el.querySelector('[data-testid="online-tile-state"]') as HTMLElement;
            const menu = el.querySelector('[data-testid="online-tile-menu"]')?.getBoundingClientRect();
            // "'s move": only the name is shortened.
            const rest = state.lastElementChild?.lastElementChild?.getBoundingClientRect();
            return {
              inside: Boolean(
                menu && menu.right <= box.right + 1 && state.getBoundingClientRect().right <= box.right + 1,
              ),
              nameShown: (name?.width ?? 0) >= box.width / 5,
              restWhole: Boolean(
                rest && rest.width > 0 && rest.right <= state.getBoundingClientRect().right + 1,
              ),
              title: state.title,
            };
          }),
        )
        .toEqual({ inside: true, nameShown: true, restWhole: true, title: `${LONG}'s move` });
    }
  });
});

test.describe("ten boards", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Add board is greyed out at ten, saying why; the ten go on", async ({ page }) => {
    test.slow();
    await openApp(page);
    for (let i = 1; i <= 10; i++) await makeBoard(page, `Board ${i}`, i % 2 === 0 ? "White" : "Black");
    await expect(page.getByTestId("online-thumbnail")).toHaveCount(9);
    const button = page.getByTestId("online-new-board");
    await expect(button).toBeDisabled();
    await expect(page.getByTestId("online-boards-full")).toHaveText(
      "You have 10 online boards. Finish or leave one first.",
    );
    expect((await page.evaluate(() => window.__eighthRankE2e?.online.calls() ?? {})).create).toBe(10);
    // Five boards wait for your move (the ones where you play White).
    await expect(badge(page)).toHaveText("5");
    expect(await layoutProblems(page)).toEqual([]);
    // Leaving one frees a place.
    await on(page, 10, "friendResigns");
    await page.getByTestId("play-panel").getByRole("button", { name: "Leave" }).click();
    await expect(button).toBeEnabled();
    await expect(page.getByTestId("online-boards-full")).toHaveCount(0);
  });
});

test.describe("the layout", () => {
  test("rail at 1440, cards at 1200, a drop-down at 800: nothing overlaps, nothing scrolls sideways", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openApp(page);
    await threeBoards(page);
    await expect(page.getByTestId("online-rail")).toBeVisible();
    expect(await layoutProblems(page)).toEqual([]);

    await page.setViewportSize({ width: 1200, height: 800 });
    await expect(page.getByTestId("online-cards")).toBeVisible();
    await expect(page.getByTestId("online-rail")).toHaveCount(0);
    await expect(page.getByTestId("online-cards").getByTestId("mini-board")).toHaveCount(0);
    await expect(page.getByTestId("online-thumbnail")).toHaveCount(2);
    expect(await layoutProblems(page)).toEqual([]);
    await thumb(page, "Mira").click();
    await expect(mainName(page)).toHaveText("Mira");

    await page.setViewportSize({ width: 800, height: 600 });
    await expect(page.getByTestId("online-menu")).toBeVisible();
    expect(await layoutProblems(page)).toEqual([]);
    await page.getByTestId("online-boards-menu").click();
    await expect(page.getByTestId("online-menu-board")).toHaveCount(3);
    await page.getByTestId("online-menu-board").filter({ hasText: "Rahul 2" }).click();
    await expect(mainName(page)).toHaveText("Rahul 2");
    expect(await layoutProblems(page)).toEqual([]);
  });

  test("the codes waiting: a pill at the top right in each layout, its list inside the window, the friend's coming said away from the board being played", async ({
    page,
  }, testInfo) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await openApp(page);
    await makeBoard(page, "Rahul 2", "White");
    /** Makes a code and keeps it waiting (Done). */
    const waitingCode = async (name: string) => {
      const dialog = await openNewBoard(page);
      await dialog.getByRole("textbox", { name: "Game name (optional)" }).fill(name);
      await dialog.getByRole("button", { name: "Create game" }).click();
      await dialog.getByRole("button", { name: "Done" }).click();
      await expect(dialog).toBeHidden();
    };
    const pill = page.getByTestId("online-waiting-codes");
    const list = page.getByTestId("online-waiting-list");
    /** The pill and its open list fit, by the name line (one board) or the other boards (more). */
    const fits = async (where: string, shot: string) => {
      await expect(pill).toBeVisible();
      expect(await covers(page, pill), `${where}: the pill`).toEqual([]);
      const box = await pill.boundingBox();
      const size = page.viewportSize();
      if (!box || !size) throw new Error("no pill");
      // At the top right: in the window's top part, in its right half.
      expect(box.y + box.height, `${where}: the pill is at the top`).toBeLessThan(size.height / 4);
      // On the right: it ends well into the right half (with wider fonts the tools start further left).
      expect(box.x + box.width, `${where}: the pill is on the right`).toBeGreaterThan(size.width * 0.55);
      await pill.click();
      await still(list);
      // Opened by you: it may lie over the board, never outside the window.
      expect(
        (await covers(page, list)).filter((p) => !p.startsWith("over")),
        `${where}: the list`,
      ).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`${shot}.png`) });
      await pill.click();
      await expect(list).toBeHidden();
      expect(await layoutProblems(page), where).toEqual([]);
    };
    // One board with a game: the pill sits by its name line, with Add board.
    await waitingCode("Mira");
    await expect(page.getByTestId("online-thumbnail")).toHaveCount(0);
    await fits("one board", "one-board");
    // The friend comes: now two boards with a game, a rail; two more codes wait.
    await on(page, 2, "friendJoins");
    await expect(thumb(page, "Mira")).toBeVisible();
    await waitingCode("Tuesday");
    await waitingCode("Sunday");
    await expect(pill).toHaveText("2 waiting");
    await expect(page.getByTestId("online-rail").getByTestId("online-waiting-codes")).toBeVisible();
    await fits("rail at 1440", "rail");
    // A small pill at the rail's right, not a bar across it.
    const pillBox = await pill.boundingBox();
    const rail = await page.getByTestId("online-rail").boundingBox();
    if (!pillBox || !rail) throw new Error("no rail");
    expect(pillBox.width, "the pill's width").toBeLessThan(rail.width / 2);
    expect(rail.x + rail.width - (pillBox.x + pillBox.width), "the pill sits at the right").toBeLessThan(16);
    // The friend's coming, said at the top right, over the rail: never over the board being played.
    await on(page, 3, "friendJoins");
    const notice = page
      .locator(".mantine-Notification-root")
      .filter({ hasText: "Your friend joined Tuesday." });
    await still(notice);
    expect(await covers(page, notice), "the notice at 1440").toEqual([]);
    // As wide as the rail, over it alone: the game's panel stays in view.
    const noticeBox = await notice.boundingBox();
    const railBox = await page.getByTestId("online-rail").boundingBox();
    expect(noticeBox && railBox && noticeBox.x >= railBox.x - 1, "the notice lies over the rail").toBe(true);
    await page.screenshot({ path: testInfo.outputPath("notice-rail.png") });
    // It stays while the pointer is on it (time to read it), and goes a few seconds after.
    await notice.hover();
    await page.waitForTimeout(5_000);
    await expect(notice).toBeVisible();
    await page.mouse.move(5, 5);
    await expect(notice).toBeHidden({ timeout: 8_000 });
    await page.setViewportSize({ width: 1200, height: 800 });
    await expect(page.getByTestId("online-cards").getByTestId("online-waiting-codes")).toBeVisible();
    await fits("cards at 1200", "cards");
    await page.setViewportSize({ width: 800, height: 600 });
    await expect(page.getByTestId("online-menu").getByTestId("online-waiting-codes")).toBeVisible();
    await fits("drop-down at 800", "menu");
    // The drop-down lists the boards with a game only: Rahul 2, Mira, Tuesday.
    await page.getByTestId("online-boards-menu").click();
    await expect(page.getByTestId("online-menu-board")).toHaveCount(3);
    await page.keyboard.press("Escape");
    // The last code's friend comes in the smallest window: said, not over the board.
    await on(page, 4, "friendJoins");
    const last = page.locator(".mantine-Notification-root").filter({ hasText: "Your friend joined Sunday." });
    await still(last);
    expect(await covers(page, last), "the notice at 800").toEqual([]);
    await page.screenshot({ path: testInfo.outputPath("notice-menu.png") });
    await expect(pill).toHaveCount(0);
  });

  test("every board can be reached and picked with the keyboard, in each layout", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openApp(page);
    await threeBoards(page);
    /** Tabs until a small board has the focus, then picks it with Enter. */
    const pickByKeyboard = async (name: string) => {
      for (let i = 0; i < 80; i++) {
        const label = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
        if (label.startsWith(`Board ${name},`)) break;
        await page.keyboard.press("Tab");
      }
      await page.keyboard.press("Enter");
      await expect(mainName(page)).toHaveText(name);
    };
    await pickByKeyboard("Rahul 2");
    await pickByKeyboard("Mira");
    await pickByKeyboard("Tuesday");
    await page.setViewportSize({ width: 1000, height: 800 });
    await expect(page.getByTestId("online-cards")).toBeVisible();
    await pickByKeyboard("Rahul 2");
    // The drop-down: opened, walked and chosen from the keyboard.
    await page.setViewportSize({ width: 780, height: 600 });
    await page.getByTestId("online-boards-menu").focus();
    await page.keyboard.press("Enter");
    const tuesday = page.getByRole("menuitem", { name: /^Board Tuesday,/ });
    for (let i = 0; i < 4 && !(await tuesday.evaluate((el) => el === document.activeElement)); i++)
      await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(mainName(page)).toHaveText("Tuesday");
  });
});

test.describe("a small board is read-only", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("clicking or dragging its pieces never makes a move: it only makes it the main board", async ({
    page,
  }) => {
    await openApp(page);
    await makeBoard(page, "Mira", "White");
    await makeBoard(page, "Rahul 2", "White");
    const mini = thumb(page, "Mira").getByTestId("mini-board");
    const box = await mini.boundingBox();
    if (!box) throw new Error("no small board");
    const square = box.width / 8;
    // e2 to e4 on Mira's small board (White at the bottom).
    await page.mouse.move(box.x + 4.5 * square, box.y + 6.5 * square);
    await page.mouse.down();
    await page.mouse.move(box.x + 4.5 * square, box.y + 4.5 * square, { steps: 6 });
    await page.mouse.up();
    await expect(mainName(page)).toHaveText("Mira");
    expect(await sends(page)).toEqual([]);
    expect(await moves(page)).toEqual([]);
    await clickSquare(page, "e2");
    await clickSquare(page, "e4");
    await expect.poll(() => moves(page)).toEqual(["e4"]);
  });
});

test.describe("voice on several boards", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a friend calling on a board not shown: a red phone flashes in its small board's top right corner, and on its card in a smaller window; answered, it goes", async ({
    page,
  }) => {
    await openApp(page);
    await makeBoard(page, "Rahul 2", "White");
    await makeBoard(page, "Mira", "White");
    // Rahul 2's friend calls while Mira is the main board.
    await on(page, 1, "friendCalls");
    const phone = thumb(page, "Rahul 2").getByTestId("online-ringing");
    await expect(phone).toBeVisible();
    await expect(phone).toHaveAttribute("aria-label", "Your friend is calling");
    await expect(thumb(page, "Mira").getByTestId("online-ringing")).toHaveCount(0);
    // In the top right corner of its small board, red, flashing.
    const corner = async () => {
      const [box, card] = [await phone.boundingBox(), await thumb(page, "Rahul 2").boundingBox()];
      if (!box || !card) throw new Error("no phone");
      return { right: card.x + card.width - (box.x + box.width), top: box.y - card.y };
    };
    const at = await corner();
    expect(at.right).toBeLessThan(8);
    expect(at.top).toBeLessThan(8);
    const look = await phone.evaluate((el) => {
      const style = getComputedStyle(el);
      return { background: style.backgroundColor, animation: style.animationName };
    });
    expect(look.animation).toMatch(/ringFlash/);
    const [r, g, b] = (look.background.match(/\d+/g) ?? []).map(Number) as [number, number, number];
    expect(r).toBeGreaterThan(180);
    expect(g + b).toBeLessThan(200);
    // A smaller window: the card has it in its corner too.
    await page.setViewportSize({ width: 1200, height: 800 });
    await expect(page.getByTestId("online-cards").getByTestId("online-ringing")).toBeVisible();
    expect((await corner()).right).toBeLessThan(8);
    await page.setViewportSize({ width: 1440, height: 900 });
    // Shown and answered: the phone goes.
    await thumb(page, "Rahul 2").click();
    await page.getByTestId("online-call-accept").click();
    await expect(page.getByTestId("online-call-on")).toBeVisible();
    await thumb(page, "Mira").click();
    await expect(thumb(page, "Rahul 2").getByTestId("online-ringing")).toHaveCount(0);
  });

  test("with reduced motion the calling phone does not flash: red, still", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openApp(page);
    await makeBoard(page, "Rahul 2", "White");
    await makeBoard(page, "Mira", "White");
    await on(page, 1, "friendCalls");
    const phone = thumb(page, "Rahul 2").getByTestId("online-ringing");
    await expect(phone).toBeVisible();
    expect(await phone.evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
  });

  test("one call at a time: a call on one board greys out Talk and Accept on the others, saying which; Voice off frees them; the paused board is marked", async ({
    page,
  }) => {
    await openApp(page);
    await makeBoard(page, "Rahul 2", "White");
    await makeBoard(page, "Mira", "White");
    // A call on Mira (the main board).
    await page.getByTestId("online-call-talk").click();
    await on(page, 2, "friendAnswersCall", true);
    await expect(page.getByTestId("online-call-on")).toBeVisible();
    // Rahul 2: Talk greyed out, saying which board has your voice.
    await thumb(page, "Rahul 2").click();
    await expect(mainName(page)).toHaveText("Rahul 2");
    await expect(page.getByTestId("online-call-talk")).toBeDisabled();
    await expect(page.getByTestId("online-call-blocked")).toHaveText("Turn off voice in 'Mira' first.");
    // Rahul 2's friend calls: it rings; Accept is greyed out, Decline is not.
    await on(page, 1, "friendCalls");
    await expect(page.getByTestId("online-call-accept")).toBeDisabled();
    await expect(page.getByTestId("online-call-decline")).toBeEnabled();
    await expect(page.getByTestId("online-call-blocked")).toBeInViewport();
    // Voice off on Mira: its small board says the call is paused; Accept works on Rahul 2.
    await thumb(page, "Mira").click();
    await page.getByTestId("online-call-voice").click();
    await expect(page.getByTestId("online-call-paused")).toHaveText("You paused this call.");
    await thumb(page, "Rahul 2").click();
    await expect(thumb(page, "Mira").getByRole("img", { name: "Call paused" })).toBeVisible();
    await page.getByTestId("online-call-accept").click();
    await expect(page.getByTestId("online-call-on")).toBeVisible();
    // Mira cannot come back on now.
    await thumb(page, "Mira").click();
    await expect(page.getByTestId("online-call-voice")).toHaveText("Voice on");
    await expect(page.getByTestId("online-call-voice")).toBeDisabled();
    await expect(page.getByTestId("online-call-blocked")).toHaveText("Turn off voice in 'Rahul 2' first.");
    expect(await page.evaluate(() => window.__eighthRankE2e?.online.callPresses() ?? [])).toEqual([
      "talk",
      "voiceOff",
      "accept",
    ]);
  });
});

test.describe("the Games list", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("each board's games under its name with both ids; the search finds them by name or id; a rename renames them, keeping when they were played", async ({
    page,
    browserName,
  }, testInfo) => {
    // About 30 steps: 7 s in WebKit here, but on a starved GitHub runner each took about 1 s and
    // the test reached its last line at the 30 s limit (CI run 50393667620, both tries).
    test.slow(browserName === "webkit", "about 30 steps, in WebKit");
    await openApp(page);
    // A game against the computer first (its row has no name, and a Continue button); while online
    // boards are open, Play shows them.
    await page.getByRole("button", { name: "Play the computer" }).click();
    const vsComputer = page.getByRole("dialog", { name: "Play the computer" });
    await vsComputer.getByText("White", { exact: true }).click();
    await vsComputer.getByRole("button", { name: "Start game" }).click();
    await expect(vsComputer).toBeHidden();
    await clickMove(page, "e2", "e4");
    await expect.poll(() => moves(page)).toHaveLength(2);
    await page.getByRole("link", { name: /^Online/ }).click();
    // Two boards, each with two moves (a game is saved from its second move).
    // Your move first, then the friend's (as it is played: the friend answers a move it has).
    const twoMoves = async (n: number, mine: [string, string], theirs: string) => {
      await clickMove(page, ...mine);
      await expect.poll(() => moves(page)).toHaveLength(1);
      await on(page, n, "friendMove", theirs);
      await expect.poll(() => moves(page)).toHaveLength(2);
    };
    await makeBoard(page, "Rahul 2", "White");
    await twoMoves(1, ["e2", "e4"], "e7e5");
    await makeBoard(page, "Mira", "White");
    await twoMoves(2, ["d2", "d4"], "d7d5");
    await page.getByRole("link", { name: "Games" }).click();
    const computerRow = page
      .getByRole("table", { name: "Saved games" })
      .getByRole("row", { name: /Stockfish/ });
    await expect(computerRow.getByRole("button", { name: "Continue" })).toBeVisible();
    await expect(computerRow.getByTestId("games-online-id")).toHaveCount(0);
    const table = page.getByRole("table", { name: "Saved games" });
    const names = table.getByTestId("games-name");
    // Newest first: Mira, then Rahul 2.
    await expect(names).toHaveText(["Mira", "Rahul 2"]);
    const rowOf = (name: string) =>
      table.getByRole("row").filter({ has: page.getByTestId("games-name").filter({ hasText: name }) });
    // Both ids, short (their last 8 characters); the whole id in each button's name.
    const onlineId = rowOf("Mira").getByTestId("games-online-id");
    const full = ((await onlineId.getAttribute("aria-label")) ?? "").replace("Copy the online game ID ", "");
    expect(full).toMatch(/^[0-9a-f]{32}$/);
    await expect(onlineId).toHaveText(`online …${full.slice(-8)}`);
    const gameId = rowOf("Mira").getByTestId("games-id");
    const row = ((await gameId.getAttribute("aria-label")) ?? "").replace("Copy the game ID ", "");
    await expect(gameId).toHaveText(`game …${row.slice(-8)}`);
    // A click copies the whole id.
    await onlineId.click();
    await expect(page.getByText("Online game ID copied.")).toBeVisible();
    expect(await copied(page)).toEqual([full]);
    // The search: by name, by a piece of the online game id, by the game id; clearing shows both.
    const search = page.getByRole("textbox", { name: "Search your games" });
    await search.fill("mira");
    await expect(names).toHaveText(["Mira"]);
    await search.fill(full.slice(4, 16));
    await expect(names).toHaveText(["Mira"]);
    await search.fill(row);
    await expect(names).toHaveText(["Mira"]);
    await search.fill("nobody");
    await expect(page.getByTestId("games-none")).toHaveText("No games match “nobody”.");
    await page.getByRole("button", { name: "Clear the search" }).click();
    await expect(names).toHaveText(["Mira", "Rahul 2"]);
    // Rahul 2 renamed on its board: its game in Games takes the name, and keeps its place (when it was played).
    await page.getByRole("link", { name: /^Online/ }).click();
    await thumb(page, "Rahul 2").click();
    await rename(page, "Tuesday blitz");
    await page.getByRole("link", { name: "Games" }).click();
    await expect(names).toHaveText(["Mira", "Tuesday blitz"]);
    await search.fill("tuesday");
    await expect(names).toHaveText(["Tuesday blitz"]);
    await search.fill("");
    await expect(names).toHaveText(["Mira", "Tuesday blitz"]);
    await page.screenshot({ path: testInfo.outputPath("games-1440.png") });
    // The window as it first opens (1280 wide): every column and button in view, nothing scrolls.
    await page.setViewportSize({ width: 1280, height: 820 });
    await expect(names).toHaveText(["Mira", "Tuesday blitz"]);
    const fits = await page.evaluate(() => {
      const box = document.querySelector('[aria-label="Saved games"]')?.parentElement;
      return box ? box.scrollWidth <= box.clientWidth + 1 : false;
    });
    expect(fits, "the table fits the window as it first opens").toBe(true);
    await page.screenshot({ path: testInfo.outputPath("games-1280.png") });
    // The page fits a smaller window: nothing cut off, the table scrolls sideways if it must.
    await page.setViewportSize({ width: 1100, height: 800 });
    await expect(names).toHaveText(["Mira", "Tuesday blitz"]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(
      true,
    );
    await page.screenshot({ path: testInfo.outputPath("games-1100.png") });
  });

  test("a game can be deleted once its board is left, not before", async ({ page }) => {
    await openApp(page);
    await makeBoard(page, "Rahul 2", "White");
    await clickMove(page, "e2", "e4");
    await expect.poll(() => moves(page)).toHaveLength(1);
    await on(page, 1, "friendMove", "e7e5");
    await expect.poll(() => moves(page)).toHaveLength(2);
    await page.getByRole("link", { name: "Games" }).click();
    const bin = page.getByRole("button", { name: /^Delete the game/ });
    await expect(bin).toBeDisabled();
    await expect(bin).toHaveAttribute(
      "title",
      "This online game is still open. Go back to it, finish it and leave its board first.",
    );
    // Over, its board still open: as before.
    await on(page, 1, "friendResigns");
    await page.getByRole("link", { name: /^Online/ }).click();
    await expect(page.getByTestId("online-result")).toContainText("1-0");
    await page.getByRole("link", { name: "Games" }).click();
    await expect(bin).toBeDisabled();
    await page.getByRole("link", { name: /^Online/ }).click();
    await page.getByTestId("online-leave").click();
    await page.getByRole("link", { name: "Games" }).click();
    await bin.click();
    await page
      .getByRole("dialog", { name: "Delete this game?" })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(page.getByTestId("games-none")).toBeVisible();
  });
});

// Parallel view (#32): every game a playable board of a fixed size, side by side; the same game as
// on the main board, drawn as a tile.
test.describe("Parallel view", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  // Three boards or more take 8 to 16 s each in WebKit here (4 to 7 s in Chromium): near the 30 s a
  // test gets on GitHub's slower runners, where the call test ran out of time at its last steps.
  // (In a beforeEach: called on the describe block, Playwright triples only a hook's own time.)
  test.beforeEach(({ browserName }) => {
    test.slow(browserName === "webkit", "three boards or more, in WebKit");
  });

  /** A tile, by its board's name. */
  const tile = (page: Page, name: string) =>
    page
      .getByTestId("online-tile")
      .filter({ has: page.getByTestId("online-tile-name").and(page.getByText(name, { exact: true })) });

  /** Picks Main board or Parallel view with the switch above the boards. */
  const pick = (page: Page, view: "Main board" | "Parallel view") =>
    page.getByTestId("online-view-switch").getByText(view, { exact: true }).click();

  /** How many tiles each row holds, top to bottom. */
  const rows = (page: Page) =>
    page.getByTestId("online-tile").evaluateAll((els) => {
      const count = new Map<number, number>();
      for (const el of els) {
        const top = Math.round(el.getBoundingClientRect().top);
        count.set(top, (count.get(top) ?? 0) + 1);
      }
      return [...count.values()];
    });

  const glowOf = (el: Locator) =>
    el.evaluate((e) => {
      const c = getComputedStyle(e);
      return { animation: c.animationName, times: c.animationIterationCount, shadow: c.boxShadow };
    });

  const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";

  /**
   * Opens a tile's ⋯ menu and clicks one of its items, in that tile's own menu (a menu just closed
   * elsewhere stays on the page while it fades out).
   */
  const fromMenu = async (page: Page, of: Locator, item: string) => {
    const button = of.getByTestId("online-tile-menu");
    await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await page
      .locator(`[id="${await button.getAttribute("aria-controls")}"]`)
      .getByTestId(item)
      .click();
  };

  test("every game a board side by side: moves on any of them, each to its own game; the arrow keys take nothing; the choice is kept", async ({
    page,
  }) => {
    await openApp(page);
    await makeBoard(page, "Rahul 2", "Black");
    // One game: nothing to put side by side, no switch.
    await expect(page.getByTestId("online-view-switch")).toHaveCount(0);
    await makeBoard(page, "Mira", "Black");
    await makeBoard(page, "Tuesday", "White");
    // The boards' size in each of the first frames drawn of Parallel view.
    await page.evaluate(() => {
      const sizes: string[] = [];
      (window as unknown as { tileSizes: string[] }).tileSizes = sizes;
      const look = () => {
        const grid = document.querySelector<HTMLElement>('[data-testid="online-parallel-grid"]');
        if (grid) sizes.push(grid.style.getPropertyValue("--tile-board"));
        if (sizes.length < 3) requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    await pick(page, "Parallel view");
    await expect(page.getByTestId("online-parallel")).toBeVisible();
    // Drawn at the size that fits from the first frame: never first at the smallest size (a slow
    // computer showed that for up to 2 s, and a click aimed then landed on another square).
    const tileSizes = () => page.evaluate(() => (window as unknown as { tileSizes: string[] }).tileSizes);
    await expect.poll(async () => (await tileSizes()).length, { timeout: 15_000 }).toBe(3);
    const fitted = await page
      .getByTestId("online-parallel-grid")
      .evaluate((grid) => (grid as HTMLElement).style.getPropertyValue("--tile-board"));
    expect(fitted).not.toBe("256px");
    expect(await tileSizes()).toEqual([fitted, fitted, fitted]);
    // Every game in the order the boards were made; no main board, no small ones.
    await expect(page.getByTestId("online-tile-name")).toHaveText(["Rahul 2", "Mira", "Tuesday"]);
    await expect(page.getByTestId("online-game")).toHaveCount(0);
    await expect(page.getByTestId("online-thumbnail")).toHaveCount(0);
    // Tuesday (you White) waits for your move and glows; on the others the friend moves first.
    await expect(tile(page, "Tuesday").getByTestId("online-tile-state")).toHaveText("Your move");
    await expect(tile(page, "Mira").getByTestId("online-tile-state")).toHaveText("Friend's move");
    // Your move is a small sign beside the board's name (#39): a hand, so it is known without its
    // colour. Its words are for a screen reader, and shown when the mouse is on it.
    const sign = tile(page, "Tuesday").getByTestId("online-tile-state");
    await expect(sign.locator("svg")).toBeVisible();
    await expect(sign).toHaveAttribute("title", "Your move");
    const signBox = await sign.boundingBox();
    const nameBox = await tile(page, "Tuesday").getByTestId("online-tile-name").boundingBox();
    expect(signBox?.width).toBeLessThanOrEqual(24);
    expect((signBox?.x ?? 0) - ((nameBox?.x ?? 0) + (nameBox?.width ?? 0))).toBeLessThan(40);
    await expect(tile(page, "Mira").getByTestId("online-tile-state").locator("svg")).toHaveCount(0);
    expect(await glowOf(tile(page, "Tuesday"))).toMatchObject({
      animation: expect.stringMatching(/yourMoveGlow/),
      times: "infinite",
    });
    expect((await glowOf(tile(page, "Mira"))).animation).toBe("none");
    // Rahul 2's friend moves: that board shows it and waits for you; the menu counts two.
    await on(page, 1, "friendMove", "e2e4");
    await expect
      .poll(() => boardPlacement(page, tile(page, "Rahul 2")))
      .toBe("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR");
    await expect(tile(page, "Rahul 2")).toHaveAttribute("data-your-move");
    await expect(badge(page)).toHaveText("2");
    // A move on each of two boards, each to its own game; the others do not change.
    await clickMove(page, "e7", "e5", tile(page, "Rahul 2"));
    await clickMove(page, "d2", "d4", tile(page, "Tuesday"));
    const [rahul, , tuesday] = await ids(page);
    await expect
      .poll(async () => (await sends(page)).map((s) => [s.game, s.message.type]))
      .toEqual([
        [rahul, "move"],
        [tuesday, "move"],
      ]);
    await expect
      .poll(() => boardPlacement(page, tile(page, "Tuesday")))
      .toBe("rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR");
    expect(await boardPlacement(page, tile(page, "Mira"))).toBe(START);
    await expect(tile(page, "Rahul 2").getByTestId("online-tile-state")).toHaveText("Friend's move");
    await expect(tile(page, "Rahul 2")).not.toHaveAttribute("data-your-move");
    await expect(badge(page)).toHaveCount(0);
    // A board's moves in a pop-up.
    await tile(page, "Rahul 2").getByTestId("online-tile-moves").click();
    await expect.poll(() => moves(page)).toEqual(["e4", "e5"]);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("list", { name: "Moves" })).toHaveCount(0);
    // Left, Right, Home and End step through no game here (no one board is the one looked at):
    // nothing takes them, and every board stays where it is.
    await page.evaluate(() => {
      const seen: [string, boolean][] = [];
      (window as unknown as { keysSeen: typeof seen }).keysSeen = seen;
      window.addEventListener("keydown", (e) => seen.push([e.key, e.defaultPrevented]));
    });
    for (const key of ["ArrowLeft", "Home", "ArrowRight", "End"]) await page.keyboard.press(key);
    expect(await page.evaluate(() => (window as unknown as { keysSeen: unknown }).keysSeen)).toEqual([
      ["ArrowLeft", false],
      ["Home", false],
      ["ArrowRight", false],
      ["End", false],
    ]);
    expect(await boardPlacement(page, tile(page, "Tuesday"))).toBe(
      "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR",
    );
    // Back to the main board: the same main board as before, at its live position; the arrow keys
    // step through its moves again.
    await pick(page, "Main board");
    await expect(mainName(page)).toHaveText("Tuesday");
    await expect.poll(() => moves(page)).toEqual(["d4"]);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => boardPlacement(page)).toBe(START);
    // The choice is kept: Parallel view again after another page, and saved for next time.
    await pick(page, "Parallel view");
    await page.getByRole("link", { name: "Games" }).click();
    await page.getByRole("link", { name: /^Online/ }).click();
    await expect(page.getByTestId("online-parallel")).toBeVisible();
    const saved = await page.evaluate(() => sessionStorage.getItem("eighth-rank-e2e-settings"));
    expect(new Map(JSON.parse(saved ?? "[]") as [string, string][]).get("online.view")).toBe('"parallel"');
    expect(await layoutProblems(page)).toEqual([]);
  });

  test("each board's draw offer, resignation, chat and call from its own tile; Leave asks once, for that game", async ({
    page,
  }) => {
    // All three boards wait for your move at once here, so all three would glow. Drawn still (reduced
    // motion): in WebKit with no graphics card (GitHub's machines) three pulsing glows redraw the
    // boards every frame, and the page stopped drawing for 25 s, so a click waited for the page in
    // vain. Measured on a fast computer: 4.8 s of the page's work in 6 s, against 0.1 s still. The
    // glow itself, pulsing and still, is checked by the other Parallel view tests.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openApp(page);
    await makeBoard(page, "Rahul 2", "White");
    await makeBoard(page, "Mira", "White");
    await makeBoard(page, "Tuesday", "White");
    await pick(page, "Parallel view");
    const [rahul, mira, tuesday] = await ids(page);
    const sent = async () => (await sends(page)).map((s) => [s.game, s.message.type]);

    // Mira's friend offers a draw: only Mira's tile asks; declined there, for Mira's game.
    await on(page, 2, "friendOffersDraw");
    await expect(tile(page, "Mira").getByTestId("online-draw-offer")).toBeVisible();
    await expect(page.getByTestId("online-draw-offer")).toHaveCount(1);
    await tile(page, "Mira").getByTestId("online-draw-decline").click();
    await expect(page.getByTestId("online-draw-offer")).toHaveCount(0);
    expect(await sent()).toEqual([[mira, "drawDecline"]]);

    // Rahul 2: a move each (the friend answers once the move has gone), then a draw offered from
    // its menu.
    await clickMove(page, "e2", "e4", tile(page, "Rahul 2"));
    await expect.poll(async () => (await sent()).at(-1)).toEqual([rahul, "move"]);
    await on(page, 1, "friendMove", "e7e5");
    await expect(tile(page, "Rahul 2").getByTestId("online-tile-state")).toHaveText("Your move");
    await fromMenu(page, tile(page, "Rahul 2"), "online-offer-draw");
    await expect(tile(page, "Rahul 2").getByTestId("online-your-offer")).toHaveText("You offered a draw.");

    // Tuesday: a move each, then Resign from its menu, asked first.
    await clickMove(page, "d2", "d4", tile(page, "Tuesday"));
    await expect.poll(async () => (await sent()).at(-1)).toEqual([tuesday, "move"]);
    await on(page, 3, "friendMove", "d7d5");
    await expect(tile(page, "Tuesday").getByTestId("online-tile-state")).toHaveText("Your move");
    await fromMenu(page, tile(page, "Tuesday"), "online-resign");
    const question = page.getByRole("dialog", { name: "Resign this game?" });
    // WebKit can click a visible button while the confirmation is still
    // sliding down. The fade finishes with the slide in both dialogs.
    await expect(question).toHaveCSS("opacity", "1");
    await question.getByRole("button", { name: "Resign" }).click();
    await expect(tile(page, "Tuesday").getByTestId("online-result")).toHaveText(
      "Your friend won: You resigned · 0-1",
    );
    await expect(tile(page, "Tuesday").getByTestId("online-tile-state")).not.toHaveText("Your move");
    expect(await sent()).toEqual([
      [mira, "drawDecline"],
      [rahul, "move"],
      [rahul, "drawOffer"],
      [tuesday, "move"],
      [tuesday, "resign"],
    ]);

    // Mira's friend writes: a red dot on Mira's Chat; opened, the words, and the dot goes.
    await on(page, 2, "chatOpens");
    await on(page, 2, "friendChats", "good luck");
    const chat = tile(page, "Mira").getByTestId("online-tile-chat");
    await expect(chat).toHaveAttribute("data-unread");
    await expect(tile(page, "Rahul 2").getByTestId("online-tile-chat")).not.toHaveAttribute("data-unread");
    await chat.click();
    await expect(page.getByTestId("online-chat-message")).toHaveText([/good luck$/]);
    await expect(chat).not.toHaveAttribute("data-unread");
    await page.getByTestId("online-chat-input").fill("you too");
    await page.getByTestId("online-chat-send").click();
    await expect.poll(async () => (await sent()).at(-1)).toEqual([mira, "chat"]);
    await page.keyboard.press("Escape");

    // Rahul 2's friend calls: the red phone on its board, its Talk button says Call; answered there.
    await on(page, 1, "friendCalls");
    await expect(tile(page, "Rahul 2").getByTestId("online-ringing")).toBeVisible();
    await expect(page.getByTestId("online-ringing")).toHaveCount(1);
    await expect(tile(page, "Rahul 2").getByTestId("online-tile-talk")).toHaveText("Call");
    await tile(page, "Rahul 2").getByTestId("online-tile-talk").click();
    await page.getByTestId("online-call-accept").click();
    await expect(tile(page, "Rahul 2").getByTestId("online-tile-talk")).toHaveText("In call");
    await expect(tile(page, "Rahul 2").getByTestId("online-ringing")).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Leave in Mira's running game asks once, for Mira only (Stay: nothing changes). A finished
    // game's Leave closes its board at once: Tuesday's goes, the others stay.
    await fromMenu(page, tile(page, "Mira"), "online-leave");
    // (Each tile keeps its own closed question's outer element on the page: count the open ones.)
    await expect(page.getByRole("dialog")).toHaveCount(1);
    const leave = page.getByRole("dialog", { name: /^Leave the game\?/ });
    await expect(leave).toHaveCSS("opacity", "1");
    await leave.getByRole("button", { name: "Stay" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await tile(page, "Tuesday").getByRole("button", { name: "Leave" }).click();
    await expect(page.getByTestId("online-tile-name")).toHaveText(["Rahul 2", "Mira"]);
    // "Open as the main board" from a tile's menu: the main board view, with that board.
    await fromMenu(page, tile(page, "Rahul 2"), "online-tile-open");
    await expect(page.getByTestId("online-parallel")).toHaveCount(0);
    await expect(mainName(page)).toHaveText("Rahul 2");
    await expect(page.getByTestId("online-call-on")).toBeVisible();
  });

  test("a board moved down by the row above (a draw offer there) still takes its moves where they are made", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await openApp(page);
    const names = ["Rahul 2", "Mira", "Tuesday", "Asha", "Club"];
    for (const name of names) await makeBoard(page, name, "White");
    await pick(page, "Parallel view");
    const club = tile(page, "Club");
    // Club is in a row below Mira's.
    await expect
      .poll(
        async () => ((await club.boundingBox())?.y ?? 0) - ((await tile(page, "Mira").boundingBox())?.y ?? 0),
      )
      .toBeGreaterThan(100);
    const before = await club.getByTestId("board").boundingBox();
    // Mira's friend offers a draw: the first row grows, and Club's board goes down with it.
    await on(page, 2, "friendOffersDraw");
    await expect(tile(page, "Mira").getByTestId("online-draw-offer")).toBeVisible();
    await expect
      .poll(async () => ((await club.getByTestId("board").boundingBox())?.y ?? 0) - (before?.y ?? 0))
      .toBeGreaterThan(10);
    // A move on Club lands on the squares clicked: e2 to e4.
    await clickMove(page, "e2", "e4", club);
    const clubId = (await ids(page))[4];
    await expect
      .poll(async () => (await sends(page)).map((s) => [s.game, (s.message as { uci?: string }).uci]))
      .toEqual([[clubId, "e2e4"]]);
    await expect.poll(() => boardPlacement(page, club)).toBe("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR");
  });

  test("the boards fit the window: two share it, three stand in a row, square and whole; they follow the window; a move still lands where it is made", async ({
    page,
  }) => {
    await openApp(page);
    await makeBoard(page, "Rahul 2", "White");
    await makeBoard(page, "Mira", "White");
    await pick(page, "Parallel view");
    /** Each tile's board [width, height] and how far the tile reaches down the window. */
    const sizes = () =>
      page.getByTestId("online-tile").evaluateAll((els) =>
        els.map((t) => {
          const b = (t.querySelector('[data-testid="board"]') as HTMLElement).getBoundingClientRect();
          return {
            w: Math.round(b.width),
            h: Math.round(b.height),
            bottom: t.getBoundingClientRect().bottom,
          };
        }),
      );
    const whole = async (min: number, max: number) => {
      // The view measures its space a moment after it appears (the boards start at the smallest
      // size): wait for the size to settle.
      await expect.poll(async () => Math.min(...(await sizes()).map((b) => b.w))).toBeGreaterThanOrEqual(min);
      await expect.poll(async () => Math.max(...(await sizes()).map((b) => b.w))).toBeLessThanOrEqual(max);
      const height = page.viewportSize()?.height ?? 0;
      for (const b of await sizes()) {
        expect(b.w, "square").toBe(b.h);
        expect(b.w).toBeGreaterThanOrEqual(min);
        expect(b.w).toBeLessThanOrEqual(max);
        expect(b.bottom, "the whole tile in the window").toBeLessThanOrEqual(height);
      }
      expect(await layoutProblems(page)).toEqual([]);
    };
    // Two games share the window, side by side, far bigger than 0.8.1's 256 px.
    await expect.poll(() => rows(page)).toEqual([2]);
    await whole(480, 640);
    // A third game: three in a row, smaller, still whole.
    await pick(page, "Main board");
    await makeBoard(page, "Tuesday", "White");
    await pick(page, "Parallel view");
    await expect.poll(() => rows(page)).toEqual([3]);
    await whole(300, 480);
    // A smaller window: smaller boards, still whole; a move on one lands where it is made.
    const before = (await sizes())[0]?.w ?? 0;
    await page.setViewportSize({ width: 1248, height: 820 });
    await expect.poll(async () => (await sizes())[0]?.w ?? 0).toBeLessThan(before);
    await whole(256, before);
    await clickMove(page, "e2", "e4", tile(page, "Mira"));
    const mira = (await ids(page))[1];
    await expect
      .poll(async () => (await sends(page)).map((s) => [s.game, (s.message as { uci?: string }).uci]))
      .toEqual([[mira, "e2e4"]]);
  });

  test("with six games the boards keep the smallest size: 3 in a row at 1248 and 1280, 4 at 1440, 5 at 1920, the rest a scroll away; nothing overlaps or sticks out", async ({
    page,
  }) => {
    test.slow(); // six boards
    await openApp(page);
    const names = ["Rahul 2", "Mira", "Tuesday", "Asha", "Club", "Dev"];
    for (const name of names) await makeBoard(page, name, "White");
    await pick(page, "Parallel view");
    await expect(page.getByTestId("online-tile-name")).toHaveText(names);
    for (const [width, perRow] of [
      [1248, [3, 3]],
      [1280, [3, 3]],
      [1440, [4, 2]],
      [1920, [5, 1]],
    ] as [number, number[]][]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => rows(page), { message: `${width} px` }).toEqual(perRow);
      const problems = await page.evaluate(() => {
        const out: string[] = [];
        const doc = document.documentElement;
        if (doc.scrollWidth > doc.clientWidth + 1) out.push(`the page scrolls sideways (${doc.scrollWidth})`);
        const tiles = [...document.querySelectorAll('[data-testid="online-tile"]')];
        for (const t of tiles) {
          const r = t.getBoundingClientRect();
          if (Math.round(r.width) !== 280) out.push(`a tile ${r.width} px wide`);
          const board = t.querySelector('[data-testid="board"]')?.getBoundingClientRect();
          if (!board || Math.round(board.width) !== 256) out.push(`a board ${board?.width} px wide`);
          else if (board.left < r.left || board.right > r.right) out.push("a board sticks out of its tile");
        }
        for (const [i, a] of tiles.entries())
          for (const b of tiles.slice(i + 1)) {
            const [p, q] = [a.getBoundingClientRect(), b.getBoundingClientRect()];
            if (p.left < q.right && q.left < p.right && p.top < q.bottom && q.top < p.bottom)
              out.push("two tiles overlap");
          }
        return out;
      });
      expect(problems, `${width} px`).toEqual([]);
    }
    // The last board is a scroll away, and can be played there.
    await page.setViewportSize({ width: 1440, height: 900 });
    const last = tile(page, "Dev");
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await clickMove(page, "e2", "e4", last);
    const devId = (await ids(page))[5];
    await expect.poll(async () => (await sends(page)).map((s) => s.game)).toEqual([devId]);
    // With reduced motion the boards waiting for you glow as strongly, still.
    await page.emulateMedia({ reducedMotion: "reduce" });
    const still = await glowOf(tile(page, "Mira"));
    expect(still.animation).toBe("none");
    expect(still.shadow).toMatch(/0px 0px 12px 4px/);
  });
});
