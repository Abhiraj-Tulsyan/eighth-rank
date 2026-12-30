import { expect, test } from "./fixtures";
import {
  clickMove,
  closeReview,
  dragMove,
  expectMoves,
  moves,
  openApp,
  playMoves,
  setPosition,
} from "./helpers";

test.describe("playing on the board", () => {
  test("starts with a ready engine and an empty game", async ({ page }) => {
    await openApp(page);
    await expect(page.getByTestId("board")).toBeVisible();
    // Named for assistive technology: the macOS real-app tests (e2e-mac/) find the board by it.
    await expect(page.getByRole("group", { name: "Chess board" })).toBeVisible();
    await expect(page.getByTestId("game-status")).toHaveText("White to move");
    await expect(page.getByText("No moves yet")).toBeVisible();
    await expect(page.getByTestId("app-version")).toHaveText("Data schema v1 · v0.1.0");
  });

  test("plays legal moves by clicking and shows them in SAN", async ({ page }) => {
    await openApp(page);
    await playMoves(page, [
      ["e2", "e4"],
      ["e7", "e5"],
      ["g1", "f3"],
    ]);
    await expectMoves(page, ["e4", "e5", "Nf3"]);
    await expect(page.getByTestId("game-status")).toHaveText("Black to move");
  });

  test("plays a move by dragging", async ({ page }) => {
    await openApp(page);
    await dragMove(page, "d2", "d4");
    await expectMoves(page, ["d4"]);
  });

  test("refuses illegal moves", async ({ page }) => {
    await openApp(page);
    await clickMove(page, "e2", "e5"); // pawns cannot jump three squares
    await clickMove(page, "e7", "e5"); // not Black's turn
    await page.waitForTimeout(300);
    expect(await moves(page)).toEqual([]);
    await expect(page.getByTestId("game-status")).toHaveText("White to move");
  });

  test("castles kingside and writes O-O", async ({ page }) => {
    await openApp(page);
    await playMoves(page, [
      ["e2", "e4"],
      ["e7", "e5"],
      ["g1", "f3"],
      ["b8", "c6"],
      ["f1", "c4"],
      ["g8", "f6"],
      ["e1", "g1"],
    ]);
    await expectMoves(page, ["e4", "e5", "Nf3", "Nc6", "Bc4", "Nf6", "O-O"]);
  });

  test("announces checkmate and stops the game", async ({ page }) => {
    await openApp(page);
    await playMoves(page, [
      ["e2", "e4"],
      ["e7", "e5"],
      ["f1", "c4"],
      ["b8", "c6"],
      ["d1", "h5"],
      ["g8", "f6"],
      ["h5", "f7"],
    ]);
    await expect(page.getByTestId("game-status")).toContainText("Checkmate — White wins (1-0)");
    await expectMoves(page, ["e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qxf7#"]);

    await clickMove(page, "e8", "f7"); // the game is over: nothing moves
    await page.waitForTimeout(300);
    expect(await moves(page)).toHaveLength(7);
  });

  test("promotes through the piece picker", async ({ page }) => {
    await openApp(page);
    await setPosition(page, "8/P7/8/8/8/8/8/k6K w - - 0 1");
    await clickMove(page, "a7", "a8");
    await page.getByRole("button", { name: "Promote to knight" }).click();
    await expectMoves(page, ["a8=N"]);
  });

  test("Enter in the piece picker promotes to a queen; the arrow keys go to the other pieces", async ({
    page,
  }) => {
    for (const [keys, move] of [
      [["Enter"], "e8=Q+"],
      [["ArrowRight", "ArrowRight", "ArrowRight", "Enter"], "e8=N"],
    ] as const) {
      await openApp(page);
      await setPosition(page, "k7/4P3/8/8/8/8/8/4K3 w - - 0 1");
      await clickMove(page, "e7", "e8");
      await expect(page.getByRole("button", { name: "Promote to queen" })).toBeFocused();
      for (const key of keys) await page.keyboard.press(key);
      await expectMoves(page, [move]);
    }
  });

  test("cancelling the piece picker undoes nothing", async ({ page }) => {
    await openApp(page);
    await setPosition(page, "8/P7/8/8/8/8/8/k6K w - - 0 1");
    await clickMove(page, "a7", "a8");
    await expect(page.getByRole("button", { name: "Promote to queen" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Promote to queen" })).toBeHidden();
    expect(await moves(page)).toEqual([]);
    await clickMove(page, "a7", "a8");
    await page.getByRole("button", { name: "Promote to queen" }).click();
    await expectMoves(page, ["a8=Q+"]);
  });

  test("flips the board, and moves still land on the right squares", async ({ page }) => {
    await openApp(page);
    await page.getByRole("button", { name: "Flip board" }).click();
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await playMoves(page, [
      ["e2", "e4"],
      ["c7", "c5"],
    ]);
    await expectMoves(page, ["e4", "c5"]);
  });

  test("Reset board puts the free board back to the start (no game is played there)", async ({ page }) => {
    await openApp(page);
    await expect(page.getByRole("button", { name: "Reset board" })).toHaveCount(0); // nothing to reset yet
    await clickMove(page, "e2", "e4");
    await expectMoves(page, ["e4"]);
    await expect(page.getByRole("button", { name: "New game" })).toHaveCount(0);
    await page.getByRole("button", { name: "Reset board" }).click();
    await expect(page.getByText("No moves yet")).toBeVisible();
    await expect(page.getByRole("button", { name: "Play the computer" })).toBeVisible();
  });
});

test.describe("pages", () => {
  test("Engines lists Stockfish's real options and the engine log", async ({ page }) => {
    await openApp(page);
    await page.getByRole("navigation", { name: "App" }).getByText("Engines").click();
    const options = page.getByRole("table", { name: "Engine options" });
    await expect(options.getByRole("row", { name: /Skill Level/ })).toContainText("20 (0–20)");
    await expect(options.getByRole("row", { name: /UCI_Elo/ })).toContainText("1320 (1320–3190)");
    await expect(page.getByTestId("engine-log")).toContainText("→ isready");
  });

  test("dark mode applies everywhere and survives navigation", async ({ page }) => {
    await openApp(page);
    await page.getByRole("navigation", { name: "App" }).getByText("Settings").click();
    await page.getByText("Dark", { exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-mantine-color-scheme", "dark");
    await page.getByRole("navigation", { name: "Main" }).getByText("Play").click();
    await expect(page.getByTestId("board")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-mantine-color-scheme", "dark");
  });

  test("Settings has tabs; each has its own address and one tab shows at a time", async ({ page }) => {
    await openApp(page);
    await page.getByRole("navigation", { name: "App" }).getByText("Settings").click();
    const tabs = page.getByRole("tab");
    await expect(tabs).toHaveText(["General", "Voice", "Accounts", "Updates", "Error reports", "About"]);
    // General opens first: appearance and sound, and nothing from the other tabs.
    await expect(page.getByRole("tab", { name: "General" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("Dark", { exact: true })).toBeVisible();
    await expect(page.getByTestId("about-version")).toHaveCount(0);
    await expect(page.getByTestId("settings-version")).toHaveCount(0);

    for (const [name, hash, shown] of [
      ["Voice", "#voice", "voice-setup"],
      ["Accounts", "#accounts", "chesscom-username"],
      ["Updates", "#updates", "settings-version"],
      ["Error reports", "#error-reports", "error-reports-auto-send"],
      ["About", "#about", "data-dir"],
    ] as const) {
      await page.getByRole("tab", { name }).click();
      await expect(page.getByRole("tab", { name })).toHaveAttribute("aria-selected", "true");
      await expect(page).toHaveURL(new RegExp(`${hash}$`));
      await expect(page.getByTestId(shown)).toBeVisible();
      await expect(page.getByRole("tabpanel")).toHaveCount(1);
    }
    // The address opens the same tab again, as the update notice does.
    await page.reload();
    await expect(page.getByRole("tab", { name: "About" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("data-dir")).toBeVisible();
  });

  test("Puzzles and Learn are both open; nothing is marked as coming soon", async ({ page }) => {
    await openApp(page);
    const nav = page.getByRole("navigation", { name: "Main" });
    await expect(nav.locator("[data-disabled]")).toHaveCount(0);
    await nav.getByRole("link", { name: "Puzzles" }).click();
    await expect(page.getByRole("tab", { name: "Puzzles", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByRole("tab", { name: "My puzzles" })).toBeVisible();
    await nav.getByRole("link", { name: "Learn" }).click();
    await expect(nav.getByRole("link", { name: "Openings" })).toBeVisible();
  });
});

test.describe("problems are explained, never hidden", () => {
  test("a database from a newer version is left untouched", async ({ page }) => {
    await page.goto("/?db=too-new");
    await expect(page.getByRole("heading", { name: "Your data could not be opened safely" })).toBeVisible();
    await expect(page.getByText(/saved by a newer version of 8th Rank/)).toBeVisible();
    await expect(page.getByTestId("board")).toHaveCount(0);
  });

  test("a missing engine is shown in the status bar, and the board still works", async ({ page }) => {
    await page.goto("/?engine=missing");
    await expect(page.getByTestId("engine-status")).toContainText("could not start the engine");
    await clickMove(page, "e2", "e4");
    await expectMoves(page, ["e4"]);
  });
});

test.describe("sound and branding", () => {
  const soundsPlayed = (page: import("@playwright/test").Page) =>
    page.evaluate(() => window.__eighthRankE2e?.soundsPlayed() ?? []);

  test("sound settings: switch, volume and preview", async ({ page }) => {
    await openApp(page);
    await page.getByRole("navigation", { name: "App" }).getByText("Settings").click();
    const preview = page.getByRole("button", { name: "Play the move sound" });
    await expect(preview).toBeEnabled();
    await preview.click();
    await expect.poll(() => soundsPlayed(page)).toEqual([{ kind: "move", volume: 0.7 }]);

    await page.getByLabel("Play sounds for moves").uncheck({ force: true });
    await expect(preview).toBeDisabled();
    await page.getByLabel("Play sounds for moves").check({ force: true });
    await expect(preview).toBeEnabled();
  });

  test("castling, check and checkmate each have their own sound", async ({ page }) => {
    await openApp(page);
    await setPosition(page, "4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1");
    await playMoves(page, [
      ["e1", "g1"], // O-O
      ["e8", "d8"],
      ["a1", "a8"], // Ra8+
    ]);
    await expect
      .poll(async () => (await soundsPlayed(page)).map((s) => s.kind))
      .toEqual(["castle", "move", "check"]);
    await setPosition(page, "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1");
    await playMoves(page, [["a1", "a8"]]); // Ra8#
    await expect.poll(async () => (await soundsPlayed(page)).at(-1)?.kind).toBe("checkmate");
  });

  test("a game that ends without mate plays the game-over sound once the last move's sound is over", async ({
    page,
  }) => {
    const sounds = () => page.evaluate(() => window.__eighthRankE2e?.soundTimes() ?? []);
    await openApp(page);
    // After 9...Kg6 of Sam Loyd's ten-move stalemate: 10.Qe6 leaves Black no move and no check.
    await setPosition(page, "2Q2bnr/4p1pq/5pkr/7p/7P/4P3/PPPP1PP1/RNB1KBNR w KQ - 1 10");
    await playMoves(page, [["c8", "e6"]]);
    await expect(page.getByTestId("game-status")).toContainText("Stalemate");
    await expect.poll(async () => (await sounds()).map((s) => s.kind)).toEqual(["move", "gameOver"]);
    const [move, over] = await sounds();
    // The move sound lasts 76 ms; the game-over sound waits for it (and a 60 ms pause).
    expect((over?.at ?? 0) - (move?.at ?? 0)).toBeGreaterThanOrEqual(130);

    // Checkmate has its own sound and no game-over sound after it.
    await setPosition(page, "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1");
    await playMoves(page, [["a1", "a8"]]); // Ra8#
    await expect.poll(async () => (await sounds()).at(-1)?.kind).toBe("checkmate");
    await page.waitForTimeout(600); // longer than any wait for the game-over sound
    expect((await sounds()).map((s) => s.kind)).toEqual(["move", "gameOver", "checkmate"]);
  });

  test("every move makes one sound, and none when sound is off", async ({ page }) => {
    await openApp(page);
    await playMoves(page, [
      ["e2", "e4"],
      ["d7", "d5"],
      ["e4", "d5"],
    ]);
    await expectMoves(page, ["e4", "d5", "exd5"]);
    // Each move's own sound: a capture sounds different from a plain move.
    await expect
      .poll(async () => (await soundsPlayed(page)).map((s) => s.kind))
      .toEqual(["move", "move", "capture"]);

    await page.getByRole("navigation", { name: "App" }).getByText("Settings").click();
    await page.getByLabel("Play sounds for moves").uncheck({ force: true });
    await page.getByRole("navigation", { name: "Main" }).getByText("Play").click();
    await playMoves(page, [["d8", "d5"]]);
    await expectMoves(page, ["e4", "d5", "exd5", "Qxd5"]);
    expect(await soundsPlayed(page)).toHaveLength(3);
  });

  test("this browser can decode every shipped sound", async ({ page }) => {
    await openApp(page);
    // Decoded offline, so the real files are checked in this browser engine
    // without making a sound.
    const decoded = await page.evaluate(async () => {
      const result: Record<string, { seconds: number; peak: number }> = {};
      for (const [kind, url] of Object.entries(window.__eighthRankE2e?.soundUrls ?? {})) {
        const bytes = await (await fetch(url)).arrayBuffer();
        const audio = await new OfflineAudioContext(1, 4800, 48000).decodeAudioData(bytes);
        let peak = 0;
        for (const sample of audio.getChannelData(0)) peak = Math.max(peak, Math.abs(sample));
        result[kind] = { seconds: audio.duration, peak };
      }
      return result;
    });
    expect(Object.keys(decoded).sort()).toEqual([
      "capture",
      "castle",
      "check",
      "checkmate",
      "chime",
      "gameOver",
      "move",
      "ring",
      "wrongMove",
    ]);
    for (const [kind, { seconds, peak }] of Object.entries(decoded)) {
      expect(seconds, kind).toBeGreaterThan(0.05);
      // Move sounds and the game-over sound are taps; a puzzle's wrong move is a short cue.
      expect(seconds, kind).toBeLessThan(kind === "wrongMove" ? 1.5 : 0.5);
      expect(peak, kind).toBeGreaterThan(0.05);
    }
  });

  test("shows the 8th Rank logo in the sidebar and as the page icon", async ({ page }) => {
    await openApp(page);
    const logo = page.locator("nav").first().locator("..").locator("img").first();
    await expect(logo).toBeVisible();
    expect(await logo.evaluate((img: HTMLImageElement) => img.naturalWidth > 0)).toBe(true);
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", /logo/);
  });
});

test.describe("playing the computer", () => {
  async function newComputerGame(
    page: import("@playwright/test").Page,
    color: "White" | "Black",
    level?: number,
  ) {
    // A game in progress: back to the free board first.
    if ((await page.getByRole("button", { name: "Play the computer" }).count()) === 0) {
      await page.getByRole("button", { name: "New game" }).click();
    }
    await page.getByRole("button", { name: "Play the computer" }).click();
    const dialog = page.getByRole("dialog", { name: "Play the computer" });
    // Mantine slides the dialog into place as it fades in.
    await expect(dialog).toHaveCSS("opacity", "1");
    await dialog.getByText(color, { exact: true }).click();
    await expect(dialog.getByRole("radio", { name: color, exact: true })).toBeChecked();
    if (level !== undefined) {
      const slider = dialog.getByRole("slider");
      await slider.focus();
      await page.keyboard.press("Home"); // level 1
      for (let i = 1; i < level; i++) await page.keyboard.press("ArrowRight");
      await expect(dialog.getByTestId("level-description")).toContainText(`${level} ·`);
    }
    await dialog.getByRole("button", { name: "Start game" }).click();
    await expect(dialog).toBeHidden();
  }

  test("the computer answers your move", async ({ page }) => {
    await openApp(page);
    await newComputerGame(page, "White", 1);
    const players = page.getByTestId("players");
    await expect(players).toHaveText(/^You\s*vs\s*Stockfish 19 · Level 1$/);
    await expect(players.getByRole("img").first()).toHaveAttribute("aria-label", "White");
    await clickMove(page, "e2", "e4");
    await expectMoves(page, ["e4", "a5"]); // the test engine plays the first legal move
    await expect(page.getByTestId("game-status")).toContainText("Your move");
  });

  test("the computer moves first when you play Black, and the board turns", async ({ page }) => {
    await openApp(page);
    await newComputerGame(page, "Black");
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await expectMoves(page, ["a3"]);
    await playMoves(page, [["e7", "e5"]]);
    await expectMoves(page, ["a3", "e5", "Ra2"]);
  });

  for (const [hardware, computer, level, threads, hashMb] of [
    // installMocks.ts: 16 threads and a "16 GB" computer (it reports 15.5 GiB): analysis would
    // get 4 threads and 512 MB. Levels 1–7: 2 threads and 64 MB; level 8: a quarter of the
    // computer's threads and half of analysis's memory.
    ["", "16 threads and 16 GB", 1, 2, 64],
    ["", "16 threads and 16 GB", 8, 4, 256],
    // ?hardware=small: 2 threads and a "2 GB" laptop (it reports 1.8 GiB): analysis 1 and 128 MB.
    ["small", "2 threads and 2 GB", 1, 2, 64],
    ["small", "2 threads and 2 GB", 8, 2, 64],
  ] as const) {
    test(`on a computer with ${computer} the computer opponent at level ${level} gets ${threads} threads and ${hashMb} MB`, async ({
      page,
    }) => {
      await openApp(page, hardware ? `/?hardware=${hardware}` : "/");
      await newComputerGame(page, "White", level);
      await clickMove(page, "e2", "e4");
      await expectMoves(page, ["e4", "a5"]);
      await page.getByRole("navigation", { name: "App" }).getByText("Engines").click();
      const log = page.getByTestId("engine-log");
      await expect(log).toContainText(`→ setoption name Threads value ${threads}`);
      await expect(log).toContainText(`→ setoption name Hash value ${hashMb}`);
      // Sent once, before the game: no other sizes.
      const sizes = (await log.textContent())?.match(/→ setoption name (Threads|Hash) value \d+/g);
      expect(sizes).toEqual([
        `→ setoption name Threads value ${threads}`,
        `→ setoption name Hash value ${hashMb}`,
      ]);
    });
  }

  test("you cannot move while the computer is thinking", async ({ page }) => {
    await page.goto("/?engine=slow");
    await expect(page.getByTestId("engine-status")).toHaveText("Stockfish 19 ready");
    await newComputerGame(page, "White");
    await clickMove(page, "e2", "e4");
    await expect(page.getByTestId("game-status")).toContainText("Stockfish 19 is thinking");
    await clickMove(page, "d2", "d4"); // ignored
    await expectMoves(page, ["e4", "a5"]);
  });

  test("take back returns to your move", async ({ page }) => {
    await openApp(page);
    await newComputerGame(page, "White");
    await clickMove(page, "e2", "e4");
    await expectMoves(page, ["e4", "a5"]);
    await page.getByRole("button", { name: "Take back" }).click();
    await expect(page.getByText("No moves yet")).toBeVisible();
    await clickMove(page, "d2", "d4");
    await expectMoves(page, ["d4", "a5"]);
  });

  test("resigning ends the game", async ({ page }) => {
    await openApp(page);
    await newComputerGame(page, "White");
    await clickMove(page, "e2", "e4");
    await expectMoves(page, ["e4", "a5"]);
    await page.getByRole("button", { name: "Resign" }).click();
    await expect(page.getByTestId("game-status")).toContainText("White resigned — Black wins (0-1)");
    await expect(page.getByRole("button", { name: "Resign" })).toBeDisabled();
    // Resigning makes no move, so the game-over sound comes at once, once.
    const kinds = () =>
      page.evaluate(() => (window.__eighthRankE2e?.soundsPlayed() ?? []).map((s) => s.kind));
    await expect.poll(kinds).toEqual(["move", "move", "gameOver"]);
  });

  test("games are saved and can be continued from the Games page", async ({ page }) => {
    await openApp(page);
    await newComputerGame(page, "White", 2);
    await clickMove(page, "e2", "e4");
    await expectMoves(page, ["e4", "a5"]);
    await page.getByRole("navigation", { name: "Main" }).getByText("Games").click();
    const row = page
      .getByRole("table", { name: "Saved games" })
      .getByRole("row", { name: /Stockfish 19 · Level 2/ });
    await expect(row).toContainText("In progress");
    await row.getByRole("button", { name: "Continue" }).click();
    await expectMoves(page, ["e4", "a5"]);
    await playMoves(page, [["d2", "d4"]]);
    await expectMoves(page, ["e4", "a5", "d4", "a4"]);
  });

  test("a game deleted in Games while it is on the board leaves the board, and does not come back", async ({
    page,
  }) => {
    await openApp(page);
    await newComputerGame(page, "White");
    await clickMove(page, "e2", "e4");
    await expectMoves(page, ["e4", "a5"]);
    const menu = page.getByRole("navigation", { name: "Main" });
    await menu.getByText("Games").click();
    await page.getByRole("button", { name: /^Delete the game/ }).click();
    await page
      .getByRole("dialog", { name: "Delete this game?" })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(page.getByTestId("games-none")).toBeVisible();
    await menu.getByText("Play", { exact: true }).click();
    await expect(page.getByText("No moves yet")).toBeVisible();
    await clickMove(page, "d2", "d4");
    await expectMoves(page, ["d4"]);
    await menu.getByText("Games").click();
    await expect(page.getByTestId("games-none")).toBeVisible();
  });

  test("the buttons under the moves stay put when the first move appears", async ({ page }) => {
    // They used to sit right under "No moves yet" and jump to the bottom with
    // the first move: a click on New game during the computer's reply was lost.
    await openApp(page);
    await newComputerGame(page, "White");
    const newGame = page.getByRole("button", { name: "New game" });
    const panelBottom = async () => {
      const box = await page
        .getByTestId("players")
        .locator("xpath=ancestor::*[contains(@class,'Paper')][1]")
        .boundingBox();
      return box ? box.y + box.height : Number.NaN;
    };
    const before = await newGame.boundingBox();
    await clickMove(page, "e2", "e4");
    await expectMoves(page, ["e4", "a5"]);
    const after = await newGame.boundingBox();
    expect(after?.y).toBeCloseTo(before?.y ?? Number.NaN, 0);
    // …at the bottom of the panel.
    expect((after?.y ?? 0) + (after?.height ?? 0)).toBeGreaterThan((await panelBottom()) - 24);
  });

  test("the level and colour are remembered for the next game", async ({ page }) => {
    await openApp(page);
    await newComputerGame(page, "Black", 6);
    await page.getByRole("button", { name: "New game" }).click();
    await page.getByRole("button", { name: "Play the computer" }).click();
    const dialog = page.getByRole("dialog", { name: "Play the computer" });
    await expect(dialog.getByTestId("level-description")).toContainText("6 · Advanced");
    await expect(dialog.getByRole("radio", { name: "Black" })).toBeChecked();
  });
});

test.describe("analysis and looking around", () => {
  const arrows = (page: import("@playwright/test").Page) =>
    page.locator('[data-testid="board"] svg.cg-shapes line');

  async function viewSetting(page: import("@playwright/test").Page, label: string, on: boolean) {
    await page.getByRole("button", { name: "View settings" }).click();
    const control = page.getByRole("switch", { name: label }).or(page.getByLabel(label));
    if (on) await control.first().check({ force: true });
    else await control.first().uncheck({ force: true });
    await page.keyboard.press("Escape");
  }

  async function computerGame(page: import("@playwright/test").Page) {
    await page.getByRole("button", { name: "Play the computer" }).click();
    const dialog = page.getByRole("dialog", { name: "Play the computer" });
    await dialog.getByText("White", { exact: true }).click();
    await dialog.getByRole("button", { name: "Start game" }).click();
    await expect(dialog).toBeHidden();
  }

  test("the free board is a plain board: no eval bar, no engine lines, no view settings", async ({
    page,
  }) => {
    await openApp(page);
    await expect(page.getByTestId("eval-bar")).toHaveCount(0);
    await expect(page.getByTestId("engine-lines")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "View settings" })).toHaveCount(0);
    await computerGame(page);
    await expect(page.getByTestId("eval-bar")).toBeVisible();
    await page.getByRole("button", { name: "New game" }).click();
    await expect(page.getByTestId("eval-bar")).toHaveCount(0);
  });

  test("in a game the eval bar shows the engine's evaluation and can be switched off at any time", async ({
    page,
  }) => {
    await openApp(page);
    await computerGame(page);
    const bar = page.getByTestId("eval-bar");
    await expect(bar).toHaveAttribute("aria-valuetext", "0.0");
    await viewSetting(page, "Eval bar", false);
    await expect(bar).toHaveCount(0);
    await playMoves(page, [["e2", "e4"]]); // still off after a move
    await expect(page.getByTestId("eval-bar")).toHaveCount(0);
    await viewSetting(page, "Eval bar", true);
    await expect(page.getByTestId("eval-bar")).toBeVisible();
  });

  test("engine lines appear only when asked, draw no arrows, and open on the board when clicked", async ({
    page,
  }) => {
    await openApp(page);
    await computerGame(page);
    await expect(page.getByTestId("engine-lines")).toHaveCount(0);
    await viewSetting(page, "Engine lines", true);
    const lines = page.getByTestId("engine-line");
    await expect(lines).toHaveCount(3);
    await expect(lines.first()).toContainText("1. a3 a5");
    await expect(arrows(page)).toHaveCount(0);

    await lines.first().click();
    const banner = page.getByTestId("line-banner");
    await expect(banner).toContainText("Engine line 1");
    await expect(banner.locator("[data-current]")).toHaveText("a3");
    await expect(page.locator("[data-preview]")).toHaveCount(1); // the board is greyed
    await page.keyboard.press("ArrowRight");
    await expect(banner.locator("[data-current]")).toHaveText("a5");
    await clickMove(page, "e2", "e4"); // looking, not playing
    await expect(page.getByText("No moves yet")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(banner).toHaveCount(0);
    await playMoves(page, [["e2", "e4"]]);
  });

  test("the number of engine lines can be chosen", async ({ page }) => {
    await openApp(page);
    await computerGame(page);
    await viewSetting(page, "Engine lines", true);
    await expect(page.getByTestId("engine-line")).toHaveCount(3);
    await page.getByRole("button", { name: "View settings" }).click();
    await page.getByRole("dialog").getByText("1", { exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("engine-line")).toHaveCount(1);
  });

  test("the analysis depth can be chosen with a slider", async ({ page }) => {
    await openApp(page);
    await computerGame(page);
    await viewSetting(page, "Engine lines", true);
    await expect(page.getByTestId("engine-depth")).toHaveText("depth 15"); // the default
    await page.getByRole("button", { name: "View settings" }).click();
    const slider = page.getByRole("dialog").getByRole("slider");
    await slider.focus();
    await page.keyboard.press("End");
    await expect(page.getByTestId("depth-value")).toHaveText("28");
    await page.keyboard.press("Home");
    await expect(page.getByTestId("depth-value")).toHaveText("5");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("engine-depth")).toHaveText("depth 5");
  });

  test("back and forward step through the game without changing it", async ({ page }) => {
    await openApp(page);
    await playMoves(page, [
      ["e2", "e4"],
      ["e7", "e5"],
      ["g1", "f3"],
    ]);
    const current = page.locator('[aria-label="Moves"] [data-current]');
    await expect(current).toHaveText("Nf3");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(current).toHaveText("e5");
    await clickMove(page, "b8", "c6"); // an old position: no moves here
    await expectMoves(page, ["e4", "e5", "Nf3"]);
    await page.getByRole("button", { name: "First move" }).click();
    await expect(current).toHaveCount(0);
    await page.keyboard.press("ArrowRight");
    await expect(current).toHaveText("e4");
    await page.locator('[aria-label="Moves"] [data-ply="1"]').click();
    await expect(current).toHaveText("e5");
    await page.getByRole("button", { name: "Last move" }).click();
    await expect(current).toHaveText("Nf3");
    await playMoves(page, [["b8", "c6"]]);
    await expectMoves(page, ["e4", "e5", "Nf3", "Nc6"]);
  });

  test("a hint first marks the piece to move, then shows where it goes", async ({ page }) => {
    await openApp(page);
    await page.getByRole("button", { name: "Play the computer" }).click();
    const dialog = page.getByRole("dialog", { name: "Play the computer" });
    await dialog.getByRole("button", { name: "Start game" }).click();
    await expect(dialog).toBeHidden();
    // chessground hides unused highlight squares (and reuses them), so count only visible ones.
    const marked = page.locator('[data-testid="board"] square.marked').filter({ visible: true });
    await expect(marked).toHaveCount(0);

    // Step 1: which piece (the test engine's best move is a2-a3).
    await page.getByRole("button", { name: "Hint" }).click();
    await expect(page.getByTestId("hint")).toHaveText("Hint: move your pawn");
    await expect(marked).toHaveCount(1);
    await expect(arrows(page)).toHaveCount(0);
    const board = await page.getByTestId("board").boundingBox();
    const mark = await marked.boundingBox();
    if (!board || !mark) throw new Error("board or mark not visible");
    const cell = board.width / 8;
    expect(Math.round((mark.x - board.x) / cell)).toBe(0); // file a
    expect(Math.round((mark.y - board.y) / cell)).toBe(6); // rank 2, White at the bottom

    // Step 2: where it goes.
    await page.getByRole("button", { name: "Show where" }).click();
    await expect(page.getByTestId("hint")).toHaveText("Hint: a3");
    await expect(arrows(page)).toHaveCount(1);
    // Both steps used: the button goes away until the next position.
    await expect(page.getByRole("button", { name: "Show where" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Hint" })).toHaveCount(0);

    // Any move clears the hint; the next position starts again at step 1.
    await clickMove(page, "e2", "e4");
    await expectMoves(page, ["e4", "a5"]);
    await expect(page.getByTestId("hint")).toHaveCount(0);
    await expect(marked).toHaveCount(0);
    await expect(arrows(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Hint" })).toBeEnabled();
  });
});

test.describe("move feedback", () => {
  // White: Kh1, Qd4. Black: Kg8, Ra8. The test engine scores by material, and
  // its first choice is the first legal move in UCI order (Qa1 here).
  const FEN = "r5k1/8/8/8/3Q4/8/8/7K w - - 0 1";

  async function start(page: import("@playwright/test").Page) {
    await openApp(page);
    await page.evaluate((fen) => window.__eighthRankE2e?.startComputerGameFrom(fen, "white"), FEN);
    // Wait until the engine has looked at the position, as a person would.
    await expect(page.getByTestId("eval-bar")).toHaveAttribute("aria-valuetext", "+4.0");
  }

  const badge = (page: import("@playwright/test").Page) =>
    page.locator('[data-testid="board"] svg.cg-custom-svgs [data-quality]');

  test("a move that loses the queen is a blunder: marked on its square, in the list and in words", async ({
    page,
  }) => {
    await start(page);
    await playMoves(page, [["d4", "a7"]]); // Qa7?? Rxa7
    await expectMoves(page, ["Qa7", "Rxa7"]);
    // The computer has replied, so the live board shows no badge (it was there while it thought).
    await expect(badge(page)).toHaveCount(0);
    await expect(page.getByTestId("move-quality").first()).toHaveText("??");
    await expect(page.getByTestId("move-quality-word")).toHaveText("Blunder");

    // Back to your move: the badge sits in the top-right corner of a7.
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(badge(page)).toHaveAttribute("data-quality", "blunder");
    await expect(badge(page)).toHaveText("??");
    const board = await page.getByTestId("board").boundingBox();
    const mark = await badge(page).boundingBox();
    if (!board || !mark) throw new Error("board or badge not visible");
    const cell = board.width / 8;
    const centre = { x: mark.x + mark.width / 2 - board.x, y: mark.y + mark.height / 2 - board.y };
    expect(Math.floor(centre.x / cell)).toBe(0); // file a
    expect(centre.x % cell).toBeGreaterThan(cell / 2); // right half of the square
    expect(Math.floor(centre.y / cell)).toBe(1); // rank 7 (White at the bottom)
    expect(centre.y % cell).toBeLessThan(cell / 2); // top half
  });

  test("the engine's own choice is the best move, and feedback can be switched off", async ({ page }) => {
    await start(page);
    await playMoves(page, [["d4", "a1"]]);
    await expect(page.getByTestId("move-quality").first()).toHaveAttribute("data-quality", "best");
    await expect(page.getByTestId("move-quality-word")).toHaveText("Best");
    await page.getByRole("button", { name: "View settings" }).click();
    // The tooltip explains the marks (it opens over the whole row; the switch fills it).
    await page.getByRole("switch", { name: "Move feedback" }).hover({ force: true });
    await expect(page.getByRole("tooltip")).toContainText("blunder ??");
    await page.getByLabel("Move feedback").uncheck({ force: true });
    await page.keyboard.press("Escape");
    await expect(page.locator('[aria-label="Moves"] [data-quality]')).toHaveCount(0);
    await expect(page.getByTestId("move-quality-word")).toHaveCount(0);
    await expect(badge(page)).toHaveCount(0);
  });

  test("the computer's moves are not judged", async ({ page }) => {
    await start(page);
    await playMoves(page, [["d4", "a1"]]);
    await expectMoves(page, ["Qa1", "Rxa1+"]);
    await expect(page.getByTestId("move-quality")).toHaveCount(1);
    await expect(badge(page)).toHaveCount(0); // the computer has replied
  });

  test("stepping back to your move shows its badge again", async ({ page }) => {
    await start(page);
    await playMoves(page, [["d4", "a1"]]);
    await expectMoves(page, ["Qa1", "Rxa1+"]);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(badge(page)).toHaveAttribute("data-quality", "best");
  });
});

test.describe("the end of a game", () => {
  const card = (page: import("@playwright/test").Page) => page.getByRole("alertdialog");

  test("checkmating the computer says 'You won!' over the board, then Analyse opens the game", async ({
    page,
  }) => {
    await openApp(page);
    await page.evaluate(() =>
      window.__eighthRankE2e?.startComputerGameFrom("6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", "white"),
    );
    await expect(card(page)).toHaveCount(0);
    await playMoves(page, [["a1", "a8"]]);
    await expect(card(page)).toBeVisible();
    // The review opens by itself: a mate at once has no turning point.
    await expect(page.getByTestId("review-none")).toHaveText(
      "No turning points: none of your moves was a clear mistake. Well played!",
    );
    await closeReview(page);
    await expect(card(page).getByRole("heading")).toHaveText("You won!");
    await expect(card(page)).toContainText("Checkmate · 1-0");
    await expect(card(page).getByRole("button", { name: "New game" })).toHaveCount(0);
    await card(page).getByRole("button", { name: "Analyse" }).click();
    // The analysis board, at the mate.
    await expect(page.getByRole("heading", { name: "Analysis" })).toBeVisible();
    await expect(page.getByText("Ra8#")).toBeVisible();
  });

  test("after resigning the computer has won; the card can be closed and Play again starts the same game", async ({
    page,
  }) => {
    await openApp(page);
    await page.getByRole("button", { name: "Play the computer" }).click();
    const dialog = page.getByRole("dialog", { name: "Play the computer" });
    await expect(dialog).toHaveCSS("opacity", "1");
    await dialog.getByText("White", { exact: true }).click();
    await expect(dialog.getByRole("radio", { name: "White", exact: true })).toBeChecked();
    await dialog.getByRole("button", { name: "Start game" }).click();
    await expect(dialog).toBeHidden();
    await playMoves(page, [["e2", "e4"]]);
    await expectMoves(page, ["e4", "a5"]);
    await page.getByRole("button", { name: "Resign" }).click();
    await closeReview(page);
    await expect(card(page).getByRole("heading")).toHaveText("Stockfish 19 won");
    await expect(card(page)).toContainText("You resigned · 0-1");

    await card(page).getByRole("button", { name: "Close" }).click();
    await expect(card(page)).toHaveCount(0);
    await expect(page.getByTestId("game-status")).toContainText("White resigned — Black wins (0-1)");

    // Play again (here from the panel): at once, White again, no dialog.
    await page.getByRole("button", { name: "Play again" }).click();
    await expect(page.getByRole("dialog", { name: "Play the computer" })).toHaveCount(0);
    await expectMoves(page, []);
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "white");
    await playMoves(page, [["e2", "e4"]]);
    await expectMoves(page, ["e4", "a5"]);
    await page.getByRole("button", { name: "Resign" }).click();
    await closeReview(page);
    // …and from the card.
    await card(page).getByRole("button", { name: "Play again" }).click();
    await expect(card(page)).toHaveCount(0);
    await expectMoves(page, []);
  });

  test("taking back a move after the end keeps the finished game in Games; playing on is a new game", async ({
    page,
  }) => {
    await openApp(page);
    await page.evaluate(() =>
      window.__eighthRankE2e?.startComputerGameFrom("6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", "white"),
    );
    await playMoves(page, [["a1", "a8"]]); // mate
    await closeReview(page);
    await expect(card(page).getByRole("heading")).toHaveText("You won!");
    await page.getByRole("button", { name: "Take back" }).click();
    await expect(card(page)).toHaveCount(0);
    await expect(page.getByTestId("game-status")).toContainText("Your move");
    await playMoves(page, [["h2", "h3"]]);
    await page.getByRole("navigation", { name: "Main" }).getByText("Games").click();
    const rows = page.getByRole("table", { name: "Saved games" }).getByRole("row");
    await expect(rows).toHaveCount(3); // the headings, then the newest game first
    await expect(rows.nth(1)).toContainText("In progress");
    await expect(rows.nth(2)).toContainText("1-0");
  });

  test("a failed result can be saved after starting a rematch", async ({ page }) => {
    await openApp(page, "/?save=fail-first-result");
    await page.evaluate(() =>
      window.__eighthRankE2e?.startComputerGameFrom("k7/8/8/8/8/8/r5PP/7K b - - 0 1", "white"),
    );
    await expect(card(page)).toContainText("Stockfish 19 won");
    await card(page).getByRole("button", { name: "Play again" }).click();
    const retry = page.getByRole("button", { name: "Retry save" });
    await retry.click();
    await expect(retry).toBeHidden();
    await expectMoves(page, []);
    await page.getByRole("navigation", { name: "Main" }).getByText("Games").click();
    const rows = page.getByRole("table", { name: "Saved games" }).getByRole("row");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(1)).toContainText("0-1");
  });

  test("a failed result can be saved while its game is still on the board", async ({ page }) => {
    await openApp(page, "/?save=fail-first-result");
    await page.evaluate(() =>
      window.__eighthRankE2e?.startComputerGameFrom("k7/8/8/8/8/8/r5PP/7K b - - 0 1", "white"),
    );
    await card(page).getByRole("button", { name: "Close" }).click();
    await expect(page.getByText("The game could not be saved: disk full")).toBeVisible();
    const retry = page.getByRole("button", { name: "Retry save" });
    await retry.click();
    await expect(retry).toBeHidden();
    await expect(page.getByText("The game could not be saved: disk full")).toBeHidden();
    await expectMoves(page, ["Ra1#"]);
    await page.getByRole("navigation", { name: "Main" }).getByText("Games").click();
    const rows = page.getByRole("table", { name: "Saved games" }).getByRole("row");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(1)).toContainText("0-1");
  });

  test("the computer checkmating you says it won", async ({ page }) => {
    await openApp(page);
    // Black (the computer) to move; the test engine plays its first move in UCI order, Ra1#.
    await page.evaluate(() =>
      window.__eighthRankE2e?.startComputerGameFrom("k7/8/8/8/8/8/r5PP/7K b - - 0 1", "white"),
    );
    await expect(card(page).getByRole("heading")).toHaveText("Stockfish 19 won");
    await expect(card(page)).toContainText("Checkmate · 0-1");
    await expectMoves(page, ["Ra1#"]);
  });

  test("a stalemate on the free board is a draw", async ({ page }) => {
    await openApp(page);
    await setPosition(page, "7k/8/6Q1/8/8/8/8/K7 w - - 0 1");
    await playMoves(page, [["g6", "f7"]]);
    await expect(card(page).getByRole("heading")).toHaveText("Draw");
    await expect(card(page)).toContainText("Stalemate · ½-½");
    // The free board: Reset board (as in the panel) and Analyse, no Play again.
    await expect(card(page).getByRole("button", { name: "Play again" })).toHaveCount(0);
    await expect(card(page).getByRole("button", { name: "Analyse" })).toBeVisible();
    await card(page).getByRole("button", { name: "Reset board" }).click();
    await expect(card(page)).toHaveCount(0);
    await expectMoves(page, []);
  });
});

test.describe("settings for games", () => {
  test("keeping finished games defaults to forever", async ({ page }) => {
    await openApp(page);
    await page.getByRole("navigation", { name: "App" }).getByText("Settings").click();
    await expect(page.getByRole("combobox", { name: "Keep finished games for" })).toHaveValue("Forever");
  });
});
