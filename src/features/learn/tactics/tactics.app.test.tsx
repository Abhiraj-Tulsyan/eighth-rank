/**
 * Learn → Tactics and mates in the whole app: the real routes, stores and
 * components, the Rust backend mocked through the generated bindings, the
 * puzzles the real first rounds of the bundled set (lichess, CC0). Moves are
 * lichess's published solutions; a wrong move is one chessops says is legal
 * and does not mate.
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Chess } from "chessops/chess";
import { parseFen } from "chessops/fen";
import type { Move } from "chessops/types";
import { makeUci, parseUci } from "chessops/util";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import handshake from "@/engine/__fixtures__/stockfish-19-handshake.txt?raw";
import { setTransportFactory } from "@/engine/engineStore";
import { ScriptedTransport, scriptFromHandshake } from "@/engine/testing/scriptedTransport";
import type { SquareSvg } from "@/features/board/Board";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/features/settings/settingsStore";
import type { AppInfo_Serialize, MockCommandHandlers, Puzzle } from "@/lib/bindings";
import { mockAppCommands } from "@/test/appCommands";
import { BACK_RANK_ROUND, MATE_IN_1_ROUND, roundFrom, TACTICS_TEST_PUZZLES } from "@/test/e2e/tacticsPuzzles";
import { renderApp } from "@/test/render";

/**
 * chessground cannot be dragged in jsdom (it has no layout): the board is
 * replaced by a stand-in that keeps what the page gave it, and a test moves
 * by calling the page's own move handler, as chessground would.
 */
const board = vi.hoisted(() => ({
  onMove: null as null | ((from: string, to: string) => void),
  fen: "",
  squareSvgs: [] as readonly SquareSvg[],
  marked: [] as readonly string[],
  arrows: [] as readonly { from: string; to: string; brush: string }[],
}));
vi.mock("@/features/board/Board", () => ({
  Board: (p: {
    fen: string;
    orientation: string;
    onMove(from: string, to: string): void;
    squareSvgs?: readonly SquareSvg[];
    marked?: readonly string[];
    arrows?: readonly { from: string; to: string; brush: string }[];
    footer?: ReactNode;
  }) => {
    board.onMove = p.onMove;
    board.fen = p.fen;
    board.squareSvgs = p.squareSvgs ?? [];
    board.marked = p.marked ?? [];
    board.arrows = p.arrows ?? [];
    return <div data-testid="board" data-orientation={p.orientation} data-fen={p.fen} />;
  },
}));

function playOnBoard(uci: string) {
  act(() => board.onMove?.(uci.slice(0, 2), uci.slice(2, 4)));
}

const HEALTHY: AppInfo_Serialize = {
  version: "0.1.0",
  dataDir: "/data/org.eighthrank.chess",
  database: { ok: true, schemaVersion: 4, migratedFrom: null, backupPath: null, error: null },
};

/** A backend with the test rounds; settings are kept (as the database keeps them). */
function backend(stored = new Map<string, string>(), overrides: Partial<MockCommandHandlers> = {}) {
  return mockAppCommands({
    appInfo: () => HEALTHY,
    settingsGetAll: () => [...stored].map(([key, valueJson]) => ({ key, valueJson })),
    settingsSet: ({ key, valueJson }) => {
      stored.set(key, valueJson);
      return null;
    },
    enginesList: () => [
      { id: 1, name: "Stockfish 19", path: "bundled:stockfish", isBundled: true, optionsJson: "{}" },
    ],
    gamesLatestUnfinished: () => null,
    myPuzzlesDueCount: () => 0,
    errorReportsPending: () => [],
    puzzlesRound: ({ filter }) => roundFrom(TACTICS_TEST_PUZZLES, filter),
    puzzlesRecord: ({ puzzleId, solved }) => ({
      puzzleId,
      solved,
      attempts: 1,
      firstTriedAt: 0,
      lastTriedAt: 0,
    }),
    ...overrides,
  });
}

beforeEach(() => {
  setTransportFactory(() => new ScriptedTransport(scriptFromHandshake(handshake)));
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, loaded: false, saveError: null });
});

async function openTactics() {
  renderApp("/");
  await screen.findByTestId("board");
  const main = within(screen.getByRole("navigation", { name: "Main" }));
  await userEvent.click(main.getByRole("link", { name: "Learn" }));
  await userEvent.click(await main.findByRole("link", { name: "Tactics and mates" }));
}

/** A legal move in the puzzle's position (after the opponent's first move) that is not its solution and does not mate. */
function wrongMove(p: Puzzle): string {
  const pos = Chess.fromSetup(parseFen(p.fen).unwrap()).unwrap();
  pos.play(parseUci(p.moves[0] as string) as Move);
  for (const [from, dests] of pos.allDests()) {
    for (const to of dests) {
      const uci = makeUci({ from, to });
      const after = pos.clone();
      after.play({ from, to });
      if (uci !== p.moves[1] && !after.isCheckmate() && pos.board.getRole(from) !== "pawn") return uci;
    }
  }
  throw new Error(`no wrong move in ${p.id}`);
}

const boxes = () =>
  within(screen.getByRole("list", { name: "This round" }))
    .getAllByRole("listitem")
    .map((li) => li.getAttribute("data-result"));

describe("Learn → Tactics and mates", () => {
  it("replays a crossed puzzle and returns to the active one without recording practice as another puzzle", async () => {
    const calls = backend();
    await openTactics();
    await userEvent.click(await screen.findByRole("button", { name: "Mate in 1" }));
    const click = async (name: string) => userEvent.click(await screen.findByRole("button", { name }));
    await click("Solve 10 puzzles");
    await click("Solution");
    await click("Next puzzle");
    await click("Hint");
    const second = board.fen;
    await click("Retry puzzle 1");
    expect(board.fen).not.toBe(second);
    expect(screen.getByTestId("tactics-counter")).toHaveTextContent("1 of 10");
    playOnBoard(MATE_IN_1_ROUND[0]?.moves[1] ?? "");
    await waitFor(() =>
      expect(screen.getByTestId("puzzle-feedback")).toHaveAttribute("data-feedback", "solved"),
    );
    await click("Return to puzzle 2");
    expect(board.fen).toBe(second);
    expect(screen.getByRole("button", { name: "Show where" })).toBeEnabled();
    expect(calls.calls.filter((c) => c.command === "puzzlesRecord")).toHaveLength(1);
    expect(boxes().slice(0, 2)).toEqual(["missed", "current"]);
  });
  it("lists the seven steps, the first suggested; the patterns are one click away", async () => {
    backend();
    await openTactics();
    const steps = await screen.findByRole("list", { name: "Puzzle path steps" });
    expect(
      within(steps)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Mate in 1", "Hanging pieces", "Forks", "Pins", "Skewers", "Discovered attacks", "Mate in 2"]);
    expect(within(steps).getByRole("button", { name: "Mate in 1" })).toHaveAttribute("data-suggested", "");
    expect(screen.getByTestId("tactics-overall")).toHaveTextContent("0 of 7 steps done.");
    await userEvent.click(screen.getByText("Checkmate patterns"));
    const patterns = await screen.findByRole("list", { name: "Checkmate patterns" });
    expect(within(patterns).getAllByRole("button")).toHaveLength(10);
    expect(screen.getByTestId("tactics-overall")).toHaveTextContent("0 of 10 patterns done.");
  });

  it("a step solved: 8 of 10 at the first try ticks it and suggests the next; wrong moves are tinted red", async () => {
    const stored = new Map<string, string>();
    const calls = backend(stored);
    await openTactics();
    await userEvent.click(await screen.findByRole("button", { name: "Mate in 1" }));
    expect(screen.getByTestId("tactics-topic")).toHaveTextContent("1. Mate in 1");
    expect(screen.getByTestId("tactics-explanation")).toHaveTextContent("Checkmate wins the game");
    // The source of the puzzles is named in Credits only (#28).
    expect(screen.getByTestId("tactics-rule")).toHaveTextContent(
      /^Solve 8 of 10 at the first try \(no wrong move, no hint, no solution shown\) to finish the step\. The easiest puzzles come first\.$/,
    );
    // The example, before its move: a green arrow shows Rb8.
    expect(board.arrows).toEqual([{ from: "b1", to: "b8", brush: "green" }]);
    await userEvent.click(screen.getByRole("button", { name: "Solve 10 puzzles" }));

    for (const [i, puzzle] of MATE_IN_1_ROUND.entries()) {
      expect(await screen.findByTestId("tactics-counter")).toHaveTextContent(`Puzzle ${i + 1} of 10`);
      await waitFor(() =>
        expect(screen.getByTestId("puzzle-feedback")).toHaveAttribute("data-feedback", "your-turn"),
      );
      if (i === 2) {
        // A wrong move first: tinted red, and the puzzle no longer counts.
        const wrong = wrongMove(puzzle);
        playOnBoard(wrong);
        expect(screen.getByTestId("puzzle-feedback")).toHaveTextContent("That's not the move. Try again.");
        expect(board.squareSvgs.map((s) => s.square)).toEqual([wrong.slice(0, 2), wrong.slice(2, 4)]);
        expect(board.squareSvgs[0]?.svg).toContain('data-mark="wrong-move"');
      }
      if (i === 6) {
        // The hint, in two steps: still solved, but not at the first try.
        // Lichess iO4XP: after 25…Nxe8, 26.Rxe8# (the rook on e1 takes the knight).
        await userEvent.click(screen.getByRole("button", { name: "Hint" }));
        expect(board.marked).toEqual(["e1"]);
        expect(screen.getByTestId("puzzle-hint")).toHaveTextContent("Hint: move your rook");
        await userEvent.click(screen.getByRole("button", { name: "Show where" }));
        expect(board.arrows).toContainEqual({ from: "e1", to: "e8", brush: "green" });
        expect(screen.getByTestId("puzzle-hint")).toHaveTextContent("Hint: Rxe8#");
        expect(screen.getByRole("button", { name: "Show where" })).toBeDisabled();
      }
      playOnBoard(puzzle.moves[1] as string);
      expect(board.squareSvgs).toEqual([]); // the tint goes with the next try
      if (i === 6) expect(await screen.findByTestId("tactics-hinted")).toBeInTheDocument();
      await userEvent.click(
        await screen.findByRole("button", { name: i === 9 ? "See your score" : "Next puzzle" }),
      );
    }

    expect(await screen.findByTestId("tactics-score")).toHaveTextContent("8 of 10 at the first try");
    expect(screen.getByTestId("tactics-verdict")).toHaveTextContent("Step done!");
    expect(boxes()).toEqual([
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
    expect(JSON.parse(stored.get("learn.tactics") as string)).toEqual({
      done: ["mate-in-1"],
      topics: { "mate-in-1": { round: 1, results: [], best: 8 } },
    });
    // Each was recorded as a lichess puzzle too: solved, except the one with a wrong move.
    const recorded = calls.calls.filter((c) => c.command === "puzzlesRecord").map((c) => c.args);
    expect(recorded).toHaveLength(10);
    expect(recorded.filter((a) => !(a as { solved: boolean }).solved)).toEqual([
      { puzzleId: MATE_IN_1_ROUND[2]?.id, solved: false },
    ]);

    await userEvent.click(screen.getByRole("button", { name: "Next step: Hanging pieces" }));
    expect(screen.getByTestId("tactics-topic")).toHaveTextContent("2. Hanging pieces");
    await userEvent.click(screen.getByRole("button", { name: "Back to the steps" }));
    const steps = await screen.findByRole("list", { name: "Puzzle path steps" });
    expect(within(steps).getByRole("button", { name: "Mate in 1" })).toHaveAttribute("data-finished", "");
    expect(within(steps).getByRole("button", { name: "Hanging pieces" })).toHaveAttribute(
      "data-suggested",
      "",
    );
    expect(screen.getByTestId("tactics-overall")).toHaveTextContent("1 of 7 steps done.");
  });

  it("7 of 10 is not enough; a round left halfway carries on after a restart", async () => {
    const stored = new Map([
      [
        "learn.tactics",
        '{"done":[],"topics":{"mate-in-1":{"round":0,"results":[true,false,true,true,false,true,true],"best":0}}}',
      ],
    ]);
    backend(stored);
    await openTactics();
    await userEvent.click(await screen.findByRole("button", { name: "Mate in 1" }));
    await userEvent.click(screen.getByRole("button", { name: "Carry on: puzzle 8 of 10" }));
    expect(await screen.findByTestId("tactics-counter")).toHaveTextContent("Puzzle 8 of 10");
    expect(boxes()).toEqual([
      "right",
      "missed",
      "right",
      "right",
      "missed",
      "right",
      "right",
      "current",
      "open",
      "open",
    ]);
    // Puzzle 8: the solution shown (not counted); 9 and 10 solved.
    await waitFor(() =>
      expect(screen.getByTestId("puzzle-feedback")).toHaveAttribute("data-feedback", "your-turn"),
    );
    // Lichess coPpg: 18…Qxb5, then 19.Qxh7# (by hand: the queen from d3 takes on h7).
    const afterQxb5 = "2b2rk1/1p2nppp/2n1p3/1q1pP3/2rP2P1/P2Q1N2/2B2P1P/R3K2R";
    expect(board.fen.split(" ")[0]).toBe(afterQxb5);
    await userEvent.click(screen.getByRole("button", { name: "Solution" }));
    expect(screen.getByTestId("puzzle-feedback")).toHaveTextContent("Here is the solution.");
    // The board stays at the move to find; the solution is a step away.
    expect(board.fen.split(" ")[0]).toBe(afterQxb5);
    const moves = within(screen.getByRole("list", { name: "Moves" }));
    expect(moves.getByRole("button", { name: "Qxb5" })).toHaveAttribute("data-current");
    await userEvent.click(screen.getByRole("button", { name: "Forward" }));
    expect(board.fen.split(" ")[0]).toBe("2b2rk1/1p2nppQ/2n1p3/1q1pP3/2rP2P1/P4N2/2B2P1P/R3K2R");
    expect(moves.getByRole("button", { name: "Qxh7#" })).toHaveAttribute("data-current");
    await userEvent.keyboard("{ArrowLeft}");
    expect(board.fen.split(" ")[0]).toBe(afterQxb5);
    await userEvent.click(await screen.findByRole("button", { name: "Next puzzle" }));
    for (const puzzle of MATE_IN_1_ROUND.slice(8)) {
      await waitFor(() =>
        expect(screen.getByTestId("puzzle-feedback")).toHaveAttribute("data-feedback", "your-turn"),
      );
      playOnBoard(puzzle.moves[1] as string);
      await userEvent.click(await screen.findByRole("button", { name: /^(Next puzzle|See your score)$/ }));
    }
    expect(await screen.findByTestId("tactics-score")).toHaveTextContent("7 of 10 at the first try");
    expect(screen.getByTestId("tactics-verdict")).toHaveTextContent(
      "8 are needed to finish the step. The next 10 puzzles are new ones.",
    );
    expect(JSON.parse(stored.get("learn.tactics") as string)).toEqual({
      done: [],
      topics: { "mate-in-1": { round: 1, results: [], best: 7 } },
    });
    await userEvent.click(screen.getByRole("button", { name: "Back to the steps" }));
    const steps = await screen.findByRole("list", { name: "Puzzle path steps" });
    expect(within(steps).getByRole("button", { name: "Mate in 1" })).not.toHaveAttribute("data-finished");
    expect(screen.getByText(/best 7 of 10/)).toBeInTheDocument();
  });

  it("a checkmate pattern: the final position, how to spot it, then its puzzles", async () => {
    backend();
    await openTactics();
    await userEvent.click(screen.getByText("Checkmate patterns"));
    await userEvent.click(await screen.findByRole("button", { name: "Back-rank mate" }));
    expect(screen.getByTestId("tactics-topic")).toHaveTextContent("1. Back-rank mate");
    expect(screen.getByTestId("tactics-recognise")).toHaveTextContent("How to spot it:");
    expect(screen.getByTestId("tactics-example")).toHaveTextContent("The final position: Re8#");
    // The mate on the board; one step back, the move before it.
    expect(board.fen).toBe("4R1k1/5ppp/8/8/8/8/5PPP/6K1 b - - 1 1");
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(board.fen).toBe("6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1");
    await userEvent.click(screen.getByRole("button", { name: "Solve 10 puzzles" }));
    expect(await screen.findByTestId("tactics-counter")).toHaveTextContent("Puzzle 1 of 10");
    // Lichess J02G9 (rating 497): White to move after 35. Rd7, the opponent's move first.
    const first = BACK_RANK_ROUND[0] as Puzzle;
    expect(screen.getByTestId("puzzle-last-move")).toHaveTextContent("White played 35. Rd7");
    expect(board.fen.split(" ")[0]).not.toBe(first.fen.split(" ")[0]);
    await userEvent.click(screen.getByRole("button", { name: "Back to the pattern" }));
    expect(screen.getByRole("button", { name: "Solve 10 puzzles" })).toBeInTheDocument();
  });

  it("says so when the puzzles cannot be loaded", async () => {
    backend(new Map(), {
      puzzlesRound: () => {
        throw { kind: "io", message: "puzzles.tsv.gz is missing" };
      },
    });
    await openTactics();
    await userEvent.click(await screen.findByRole("button", { name: "Forks" }));
    await userEvent.click(screen.getByRole("button", { name: "Solve 10 puzzles" }));
    expect(await screen.findByTestId("tactics-error")).toHaveTextContent(
      "Could not load the puzzles: puzzles.tsv.gz is missing",
    );
  });

  it("a mate in two plays the opponent's reply by itself", async () => {
    backend();
    await openTactics();
    await userEvent.click(screen.getByText("Checkmate patterns"));
    await userEvent.click(await screen.findByRole("button", { name: "Back-rank mate" }));
    await userEvent.click(screen.getByRole("button", { name: "Solve 10 puzzles" }));
    // Lichess J02G9: 35... Ra1+ 36. Rd1 Rxd1#.
    await waitFor(() =>
      expect(screen.getByTestId("puzzle-feedback")).toHaveAttribute("data-feedback", "your-turn"),
    );
    playOnBoard("a7a1");
    expect(screen.getByTestId("puzzle-feedback")).toHaveTextContent("Correct! Keep going.");
    expect(screen.queryByRole("button", { name: "Hint" })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("puzzle-last-move")).toHaveTextContent("White played 36. Rd1"),
    );
    expect(screen.getByTestId("puzzle-feedback")).toHaveAttribute("data-feedback", "your-turn");
    playOnBoard("a1d1");
    expect(screen.getByTestId("puzzle-feedback")).toHaveTextContent("Solved!");
    await waitFor(() => expect(boxes()[0]).toBe("right"));
  });

  it("the last step done finishes the path; another round and the way back from the score", async () => {
    const others = ["hanging-pieces", "forks", "pins", "skewers", "discovered-attacks", "mate-in-2"];
    const stored = new Map([
      [
        "learn.tactics",
        JSON.stringify({
          done: others,
          topics: {
            "mate-in-1": {
              round: 2,
              results: [true, true, true, true, true, true, true, true, true],
              best: 5,
            },
          },
        }),
      ],
    ]);
    const calls = backend(stored);
    await openTactics();
    expect(await screen.findByTestId("tactics-overall")).toHaveTextContent("6 of 7 steps done.");
    await userEvent.click(screen.getByRole("button", { name: "Mate in 1" }));
    expect(screen.getByTestId("tactics-standing")).toHaveTextContent("Your best round so far: 5 of 10.");
    await userEvent.click(screen.getByRole("button", { name: "Carry on: puzzle 10 of 10" }));
    // Round 2 of the test set (it has one round, so the first comes again).
    expect(calls.calls.find((c) => c.command === "puzzlesRound")?.args).toMatchObject({
      filter: { round: 2 },
    });
    await waitFor(() =>
      expect(screen.getByTestId("puzzle-feedback")).toHaveAttribute("data-feedback", "your-turn"),
    );
    playOnBoard(MATE_IN_1_ROUND[9]?.moves[1] as string);
    await userEvent.click(await screen.findByRole("button", { name: "See your score" }));
    expect(screen.getByTestId("tactics-score")).toHaveTextContent("10 of 10 at the first try");
    expect(screen.getByTestId("tactics-verdict")).toHaveTextContent("Step done, and with it all the steps!");
    expect(screen.queryByRole("button", { name: /^Next step/ })).not.toBeInTheDocument();
    // Back to the step: done, the best round kept, the next round offered.
    await userEvent.click(screen.getByRole("button", { name: "Back to the step" }));
    expect(screen.getByTestId("tactics-standing")).toHaveTextContent(
      "Done. Your best round: 10 of 10 at the first try.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Solve 10 new puzzles" }));
    expect(await screen.findByTestId("tactics-counter")).toHaveTextContent("Puzzle 1 of 10");
    await userEvent.click(screen.getByRole("button", { name: "Back to the step" }));
    await userEvent.click(screen.getByRole("button", { name: "Back to the steps" }));
    expect(await screen.findByTestId("tactics-overall")).toHaveTextContent("All 7 steps done.");
  });

  it("a pattern done; from the score, another round starts at once", async () => {
    const stored = new Map([
      [
        "learn.tactics",
        JSON.stringify({
          done: [],
          topics: {
            "back-rank": {
              round: 0,
              results: [true, true, true, true, true, true, true, true, true],
              best: 0,
            },
          },
        }),
      ],
    ]);
    backend(stored);
    await openTactics();
    await userEvent.click(screen.getByText("Checkmate patterns"));
    await userEvent.click(await screen.findByRole("button", { name: "Back-rank mate" }));
    await userEvent.click(screen.getByRole("button", { name: "Carry on: puzzle 10 of 10" }));
    await waitFor(() =>
      expect(screen.getByTestId("puzzle-feedback")).toHaveAttribute("data-feedback", "your-turn"),
    );
    // Lichess KeEgv: 24. Qf3 Qe1+ 25. Rxe1 Rxe1# (Black mates); the solution shown counts as missed.
    await userEvent.click(screen.getByRole("button", { name: "Solution" }));
    await userEvent.click(await screen.findByRole("button", { name: "See your score" }));
    expect(screen.getByTestId("tactics-score")).toHaveTextContent("9 of 10 at the first try");
    expect(screen.getByTestId("tactics-verdict")).toHaveTextContent("Pattern done!");
    expect(screen.getByRole("button", { name: "Next pattern: Smothered mate" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Solve 10 more puzzles" }));
    expect(await screen.findByTestId("tactics-counter")).toHaveTextContent("Puzzle 1 of 10");
    expect(boxes()).toEqual([
      "current",
      "open",
      "open",
      "open",
      "open",
      "open",
      "open",
      "open",
      "open",
      "open",
    ]);
  });

  it("when progress cannot be saved, says so", async () => {
    backend(new Map(), {
      settingsSet: () => {
        throw { kind: "database", message: "disk full" };
      },
    });
    await openTactics();
    await userEvent.click(await screen.findByRole("button", { name: "Mate in 1" }));
    await userEvent.click(screen.getByRole("button", { name: "Solve 10 puzzles" }));
    await waitFor(() =>
      expect(screen.getByTestId("puzzle-feedback")).toHaveAttribute("data-feedback", "your-turn"),
    );
    playOnBoard(MATE_IN_1_ROUND[0]?.moves[1] as string);
    expect(await screen.findByText("Your progress could not be saved: disk full")).toBeInTheDocument();
  });
});
