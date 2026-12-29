/**
 * The real macOS app: the bundled 8th Rank.app in its real WKWebView, the
 * bundled Stockfish and a real database in a temporary folder, driven with
 * real clicks and keys through Appium's Mac2 driver (XCTest). Run with
 * `pnpm e2e:mac` on a Mac (docs/testing.md, "Real app on macOS").
 *
 * Every test launches its own app on a new, empty data folder and closes it
 * afterwards, checking that no app or Stockfish is left running
 * (docs/testing.md, "Every test stands alone").
 *
 * Expected moves come from the rules of chess (chessops) and from the
 * published lichess puzzle the app shows, never from what the app answers.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { Chess, type Position } from "chessops/chess";
import { parseFen } from "chessops/fen";
import { makeSan, parseSan } from "chessops/san";
import type { NormalMove } from "chessops/types";
import { makeSquare, parseUci } from "chessops/util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  APP_BINARY,
  COMMAND,
  click,
  clickIn,
  clickSquares,
  closeApp,
  ENGINE_BINARY,
  gone,
  inside,
  keys,
  launchApp,
  type MacApp,
  movesIn,
  processes,
  saveDiagnostics,
  show,
  VERSION,
  WINDOW_TITLE,
  waitFor,
  windowAndScreen,
} from "./driver";
import { area, descendants, lines, named, sameText } from "./screen";

let app: MacApp;
/** The app this test launched, until it is closed (none if the launch failed). */
let launched: MacApp | undefined;

beforeEach(async () => {
  launched = undefined;
  app = await launchApp(); // a new app on a new, empty data folder
  launched = app;
});

afterEach(async ({ task }) => {
  if (!launched) return;
  if (task.result?.state === "fail") await saveDiagnostics(launched, task.name);
  const closing = launched;
  launched = undefined;
  await closeApp(closing);
});

const sideName = (side: "white" | "black") => (side === "white" ? "White" : "Black");

/** A move written in UCI (as lichess writes puzzles), which must be a board move. */
function uci(text: string): NormalMove {
  const move = parseUci(text);
  if (!move || !("from" in move)) throw new Error(`not a board move: ${text}`);
  return move;
}

/** A puzzle of the bundled lichess set, by id: its position and moves (the first is the opponent's). */
function bundledPuzzle(id: string): { fen: string; moves: string[] } {
  const set = gunzipSync(
    readFileSync(join(resolve(import.meta.dirname, ".."), "src-tauri", "resources", "puzzles.tsv.gz")),
  ).toString("utf8");
  const row = set.split("\n").find((line) => line.startsWith(`${id}\t`));
  if (!row) throw new Error(`puzzle ${id} is not in the bundled set`);
  const [, fen = "", moves = ""] = row.split("\t");
  return { fen, moves: moves.split(" ") };
}

/** Plays 1. e4 with two clicks and checks that `who` answers with a legal move. */
async function e4AndAnAnswer(who: "Stockfish" | "Maia"): Promise<void> {
  await clickSquares(app, "white", "e2", "e4");
  const shown = await waitFor(
    app,
    `1. e4 and ${who}'s answer in the move list`,
    (root) => {
      const list = movesIn(root);
      return list.length >= 2 ? list : undefined;
    },
    30_000,
  );
  expect(shown).toHaveLength(2);
  expect(shown[0]).toBe("e4");
  // The answer is a legal move for Black after 1. e4, written in standard notation.
  const pos = Chess.default();
  const e4 = parseSan(pos, "e4");
  if (!e4) throw new Error("e4 is not legal at the start");
  pos.play(e4);
  const reply = parseSan(pos, shown[1] ?? "");
  expect(reply, `"${shown[1]}" is not a legal move for Black after 1. e4`).toBeDefined();
  if (reply) expect(makeSan(pos, reply)).toBe(shown[1]);
}

describe("the real app on macOS", () => {
  it("opens: the window, the sidebar (Play, Online, Sessions, Games, Analysis, Puzzles, Learn), the version", async () => {
    const root = await waitFor(app, "the sidebar", (r) => {
      const nav = area(r, "Main");
      return nav && lines(nav).length >= 5 ? r : undefined;
    });
    expect(
      descendants(root).some((n) => n.type === "XCUIElementTypeWindow" && n.title === WINDOW_TITLE),
    ).toBe(true);
    // The window opens wholly on the screen, even a small one (GitHub's Macs have 1024×768;
    // the window, 1280 wide, used to open there 128 points off the left edge).
    const { window: win, screen } = await windowAndScreen(app);
    expect(inside(win, screen), `the ${show(win)} window on the ${show(screen)} screen`).toBe(true);
    const main = area(root, "Main");
    const bottom = area(root, "App");
    expect(main && lines(main)).toEqual([
      "Play",
      "Online",
      "Sessions",
      "Games",
      "Analysis",
      "Puzzles",
      "Learn",
    ]);
    expect(bottom && lines(bottom)).toEqual(["Engines", "Settings", "Report an issue", "Request a feature"]);
    // The status bar: the engine, and "Data schema v<n> · v<version>" (spaces may come apart).
    expect(lines(root).some((l) => /^Stockfish\b.* ready$/.test(l))).toBe(true);
    expect(
      lines(root).some((l) => l.startsWith("Data schema") && l.replace(/\s/g, "").endsWith(`v${VERSION}`)),
    ).toBe(true);
  });

  it("Play: a game against the computer at level 1; a move made with two clicks, and Stockfish answers", async () => {
    await click(app, '"Play the computer"', (root) => named(root, "Play the computer"));
    await clickIn(app, "You play", "White");
    await click(app, "the level slider", (root) =>
      descendants(root).find((n) => n.type === "XCUIElementTypeSlider"),
    );
    await keys(app, "XCUIKeyboardKeyHome"); // the lowest level
    await waitFor(app, "level 1", (root) => lines(root).some((l) => /(^|\D)1\s*·/.test(l)));
    await click(app, '"Start game"', (root) => named(root, "Start game"));
    await waitFor(app, "the dialog to close", (root) => !named(root, "Start game"));

    await e4AndAnAnswer("Stockfish");
  });

  it("Play: a game against Maia, whose own network answers", async () => {
    await click(app, '"Play the computer"', (root) => named(root, "Play the computer"));
    await clickIn(app, "You play", "White");
    await clickIn(app, "Opponent", "Maia");
    await waitFor(app, "Maia's first rating", (root) => lines(root).some((l) => sameText(l, "1000")));
    await click(app, '"Start game"', (root) => named(root, "Start game"));
    await waitFor(app, "the dialog to close", (root) => !named(root, "Start game"));
    await waitFor(app, "its name", (root) => lines(root).some((l) => sameText(l, "Maia 1000")));
    await e4AndAnAnswer("Maia");
  });

  it("Puzzles: a puzzle from the bundled lichess set; its first move played on the board is taken", async () => {
    await clickIn(app, "Main", "Puzzles");
    // The first time, the puzzle set is loaded into its own database (a few seconds).
    const prompt = await waitFor(
      app,
      "a puzzle from the bundled set",
      (root) =>
        lines(root)
          .map((l) => /Your turn: find the best move for (White|Black)\./.exec(l)?.[1])
          .find(Boolean),
      120_000,
    );
    // "Puzzle 94YM7" (WebKit gives "Puzzle " and the id as two texts, joined by `lines`). A lichess
    // id is five letters and digits, so the sidebar's "Puzzles" is not taken for "Puzzle s".
    const id = await waitFor(app, "the puzzle's id", (root) =>
      lines(root)
        .map((l) => /^Puzzle\s*([A-Za-z0-9]{5})$/.exec(l)?.[1])
        .find(Boolean),
    );

    // The lichess record: the position before the opponent's move, then the moves (theirs first).
    const puzzle = bundledPuzzle(id);
    const pos: Position = Chess.fromSetup(parseFen(puzzle.fen).unwrap()).unwrap();
    pos.play(uci(puzzle.moves[0] ?? ""));
    const side = pos.turn;
    expect(prompt, "the side to move in the puzzle").toBe(sideName(side));

    const best = uci(puzzle.moves[1] ?? "");
    await clickSquares(app, side, makeSquare(best.from), makeSquare(best.to));
    pos.play(best);
    if (puzzle.moves.length === 2) {
      await waitFor(app, '"Solved!"', (root) => lines(root).some((l) => l.includes("Solved!")), 10_000);
    } else {
      // Taken as right: the opponent answers with the puzzle's next move.
      const reply = uci(puzzle.moves[2] ?? "");
      const mover = pos.turn;
      const expected = `${sideName(mover)} played ${pos.fullmoves}${mover === "white" ? "." : "…"} ${makeSan(pos, reply)}`;
      await waitFor(app, `"${expected}"`, (root) => lines(root).some((l) => l.includes(expected)), 10_000);
    }
  });

  it("Learn → Basics: the first lesson's first step, three squares of the e-file tapped on the board", async () => {
    await clickIn(app, "Main", "Learn");
    await clickIn(app, "Basics lessons", "The board");
    await waitFor(app, "the first step", (root) =>
      lines(root).some((l) => l.includes("Tap three squares of the e-file.")),
    );
    const seen = await waitFor(app, "which side the board is seen from", (root) =>
      lines(root)
        .map((l) => /Seen\s*from\s*(White|Black)/.exec(l)?.[1])
        .find(Boolean),
    );
    const side = seen === "White" ? "white" : "black";
    // The e-file (FIDE Laws 2.4): e1 to e8.
    for (const [i, square] of ["e2", "e5", "e7"].entries()) {
      await clickSquares(app, side, square);
      if (i < 2) {
        const found = `Found: ${i + 1} of 3`;
        await waitFor(app, `"${found}"`, (root) => lines(root).some((l) => l.includes(found)));
      }
    }
    await waitFor(
      app,
      "the step marked done",
      (root) => !!named(root, "Step 1, done") && lines(root).some((l) => l.includes("Done")),
    );
  });

  it("Settings: it opens, and its tabs switch (About shows this test's data folder, then Updates)", async () => {
    await clickIn(app, "App", "Settings");
    await waitFor(app, "the General tab", (root) => lines(root).some((l) => l.includes("Appearance")));

    await click(app, '"About"', (root) => named(root, "About"));
    await waitFor(app, "the About tab with this test's data folder", (root) =>
      lines(root).some((l) => l.includes(app.dataDir)),
    );

    await click(app, '"Updates"', (root) => named(root, "Updates"));
    const root = await waitFor(app, "the Updates tab", (r) =>
      named(r, "Check for updates") ? r : undefined,
    );
    expect(lines(root).some((l) => sameText(l, `Version ${VERSION}`))).toBe(true);
    expect(lines(root).some((l) => l.includes(app.dataDir))).toBe(false); // About is gone
  });

  it("quits with ⌘Q, and the bundled Stockfish stops with it", async () => {
    // The engine is ready (launchApp waited for it): the bundled Stockfish runs.
    expect(processes(ENGINE_BINARY).length).toBeGreaterThan(0);
    // XCTest may report the app it typed into as gone: what counts is that it quit.
    let typing: unknown;
    await keys(app, { key: "q", modifierFlags: COMMAND }).catch((err: unknown) => {
      typing = err;
    });
    if (!(await gone(APP_BINARY, 30_000))) throw typing ?? new Error("the app did not quit on ⌘Q");
    expect(await gone(ENGINE_BINARY, 10_000)).toBe(true);
  });
});
