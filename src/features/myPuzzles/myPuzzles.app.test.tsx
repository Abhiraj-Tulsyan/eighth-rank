/**
 * Your mistakes become your puzzles, in the whole app: the real routes,
 * stores and components; the Rust backend mocked through the generated
 * bindings, the review's engine the browser tests' material engine (it sees
 * a queen left to be taken), the play engine replaying a Stockfish handshake.
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import handshake from "@/engine/__fixtures__/stockfish-19-handshake.txt?raw";
import { setTransportFactory } from "@/engine/engineStore";
import { ScriptedTransport, scriptFromHandshake } from "@/engine/testing/scriptedTransport";
import { useAnalysisBoard } from "@/features/analysis/analysisBoard";
import { movesTo } from "@/features/analysis/tree";
import { newGame, playUci } from "@/features/game/game";
import { useGameStore } from "@/features/game/gameStore";
import { gameToPgn } from "@/features/game/pgn";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/features/settings/settingsStore";
import {
  type AppInfo_Serialize,
  commands,
  type MockCommandHandlers,
  type PersonalPuzzle_Serialize,
} from "@/lib/bindings";
import { mockAppCommands } from "@/test/appCommands";
import { MaterialEngineTransport } from "@/test/e2e/materialEngine";
import {
  forkPuzzle,
  personalPuzzle,
  QUEEN_FEN,
  scheduleLikeTheBackend,
  storedFrom,
} from "@/test/myPuzzleFixtures";
import { renderApp } from "@/test/render";
import { line, ScriptedAnalyser } from "@/test/scriptedAnalyser";
import { EngineAnalyser, setAnalyserFactory } from "./analyser";
import { localDay } from "./days";
import { useMyPuzzlesStore } from "./myPuzzlesStore";
import { useReviewStore } from "./reviewStore";

/**
 * chessground cannot be dragged in jsdom (it has no layout): the board is
 * replaced by a stand-in that keeps what the page gave it, and a test moves
 * by calling the page's own move handler, as chessground would.
 */
const board = vi.hoisted(() => ({
  onMove: null as null | ((from: string, to: string) => void),
  marked: [] as readonly string[],
  arrows: [] as readonly { from: string; to: string; brush: string }[],
}));
vi.mock("@/features/board/Board", () => ({
  Board: (p: {
    fen: string;
    orientation: string;
    onMove(from: string, to: string): void;
    marked?: readonly string[];
    arrows?: readonly { from: string; to: string; brush: string }[];
    overlay?: ReactNode;
    footer?: ReactNode;
    aside?: ReactNode;
  }) => {
    board.onMove = p.onMove;
    board.marked = p.marked ?? [];
    board.arrows = p.arrows ?? [];
    return (
      <div data-testid="board" data-orientation={p.orientation} data-fen={p.fen}>
        {p.aside}
        {p.overlay}
        {p.footer}
      </div>
    );
  },
}));

/** Plays from→to on the board shown, as chessground reports a move. */
function playOnBoard(from: string, to: string) {
  act(() => board.onMove?.(from, to));
}

const HEALTHY: AppInfo_Serialize = {
  version: "0.1.0",
  dataDir: "/data/org.eighthrank.chess",
  database: { ok: true, schemaVersion: 4, migratedFrom: null, backupPath: null, error: null },
};
const GAME_ID = "01938a6b-0000-7000-8000-0000000000aa";
/** White's queen on d4 is attacked by the pawn on e5. */
const QUEEN_ATTACKED = "rnbqkbnr/pppp1ppp/8/4p3/3Q4/8/PPP1PPPP/RNB1KBNR w KQkq - 0 3";

/** A backend with your puzzles in memory, scheduled as Rust schedules them. */
function backend(puzzles: PersonalPuzzle_Serialize[] = [], overrides: Partial<MockCommandHandlers> = {}) {
  const stored = new Map<string, string>();
  const mine = new Map(puzzles.map((p) => [p.id, p]));
  const games = new Map<string, string>();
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
    gamesSave: ({ input }) => {
      games.set(GAME_ID, input.pgn);
      return GAME_ID;
    },
    gamesList: () => [],
    gamesGet: ({ id }) => {
      const pgn = games.get(id);
      if (!pgn) throw { kind: "notFound", message: `not found: game ${id}` };
      return {
        id,
        status: "finished",
        mode: "vs_engine",
        white: "You",
        black: "Stockfish 19 · Level 1",
        engineSetupJson: null,
        startFen: null,
        pgn,
        result: "0-1",
        termination: null,
        plyCount: 2,
        createdAt: 1,
        updatedAt: 1,
      };
    },
    myPuzzlesSave: ({ puzzles: inputs, today }) => {
      for (const [i, input] of inputs.entries())
        mine.set(`saved-${i}`, storedFrom(input, `saved-${i}`, today));
      return { added: inputs.length, again: 0 };
    },
    myPuzzlesList: () => [...mine.values()],
    myPuzzlesDueCount: ({ today }) => [...mine.values()].filter((p) => p.dueOn && p.dueOn <= today).length,
    myPuzzlesRecord: ({ id, result, today }) => {
      const p = mine.get(id);
      if (!p) throw { kind: "notFound", message: "not found" };
      const next = scheduleLikeTheBackend(p.stage, result, today);
      const updated = {
        ...p,
        stage: next.stage,
        dueOn: next.dueOn,
        learned: next.dueOn === null,
        tries: p.tries + 1,
      };
      mine.set(id, updated);
      return updated;
    },
    myPuzzlesDelete: ({ id }) => mine.delete(id),
    ...overrides,
  });
}

beforeEach(() => {
  setTransportFactory(() => new ScriptedTransport(scriptFromHandshake(handshake)));
  setAnalyserFactory(
    () =>
      new EngineAnalyser({
        engine: () => ({ id: 1, name: "Stockfish 19" }),
        createTransport: () => new MaterialEngineTransport(),
      }),
  );
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, loaded: false, saveError: null });
});

/** You are White in the position where the queen is attacked; you leave it (3.Nc3??), 3...a5, and resign. */
async function blunderAndResign(maia: number | null = null) {
  await screen.findByTestId("board");
  act(() => {
    useGameStore.getState().startGame({ color: "white", level: 1, maia });
    useGameStore.setState((s) => ({ game: newGame(QUEEN_ATTACKED), boardSync: s.boardSync + 1 }));
  });
  act(() => {
    useGameStore.getState().tryMove("b1", "c3");
    const s = useGameStore.getState();
    s.applyComputerMove("a7a5", s.generation);
  });
  await userEvent.click(await screen.findByRole("button", { name: "Resign" }));
}

describe("the game review", () => {
  it("opens by itself when the game ends, shows the blunder, and saves its puzzle for today", async () => {
    const calls = backend();
    renderApp("/");
    await blunderAndResign();
    const review = await screen.findByRole("dialog", { name: "Review of your game" });
    const moment = await within(review).findByTestId("review-moment");
    expect(moment).toHaveTextContent("3. Nc3??");
    // The coach: nothing guards d4 once the knight has gone to c3.
    expect(within(moment).getByTestId("review-explanation")).toHaveTextContent(
      "Your queen on d4 can be taken for free. exd4 wins it.",
    );
    expect(within(moment).getByRole("img", { name: /The position before 3\. Nc3/ })).toBeInTheDocument();
    await userEvent.click(within(review).getByRole("button", { name: "Save 1 puzzle" }));
    expect(await within(review).findByTestId("review-saved")).toHaveTextContent("1 puzzle saved.");
    const save = calls.calls.find((c) => c.command === "myPuzzlesSave");
    expect(save?.args).toMatchObject({
      today: localDay(),
      puzzles: [
        {
          gameId: GAME_ID,
          opponent: "Stockfish 19 · Level 1",
          ply: 0,
          fen: QUEEN_ATTACKED,
          played: "b1c3",
          kind: "safe",
          solution: ["d4e5"],
          accepted: ["d4e5"],
          explanationKey: "coach.hangs",
          engine: "Stockfish 19",
          depth: 16,
        },
      ],
    });
    // The menu counts it; Open My puzzles shows it, ready to solve.
    await waitFor(() => expect(screen.getByTestId("nav-puzzles-due")).toHaveTextContent("1"));
    await userEvent.click(within(review).getByRole("button", { name: "Open My puzzles" }));
    expect(await screen.findByTestId("my-puzzle-feedback")).toHaveTextContent(
      "Your turn: find a safe move for White.",
    );
    expect(screen.getByRole("tab", { name: /^My puzzles/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("dialog", { name: "Review of your game" })).toBeNull();
  });

  it("after a game against Maia: the puzzle says so, and Stockfish judged", async () => {
    const calls = backend();
    renderApp("/");
    await blunderAndResign(1400);
    const review = await screen.findByRole("dialog", { name: "Review of your game" });
    await userEvent.click(await within(review).findByRole("button", { name: "Save 1 puzzle" }));
    const save = calls.calls.find((c) => c.command === "myPuzzlesSave");
    expect(save?.args).toMatchObject({ puzzles: [{ opponent: "Maia 1400", engine: "Stockfish 19" }] });
  });

  it("switched off, it waits for 'Review this game' on the card; the switch is stored", async () => {
    const calls = backend();
    renderApp("/settings");
    await userEvent.click(
      await screen.findByLabelText(/^Offer a review after every game against the computer/),
    );
    expect(calls.calls).toContainEqual({
      command: "settingsSet",
      args: { key: "review.offerAfterGame", valueJson: "false" },
    });
    await userEvent.click(within(screen.getByRole("navigation", { name: "Main" })).getByText("Play"));
    await blunderAndResign();
    const card = await screen.findByRole("alertdialog");
    expect(screen.queryByRole("dialog", { name: "Review of your game" })).toBeNull();
    await userEvent.click(within(card).getByRole("button", { name: "Review this game" }));
    const review = await screen.findByRole("dialog", { name: "Review of your game" });
    await within(review).findByTestId("review-moment");
    // Not now: nothing saved, the review closed.
    await userEvent.click(within(review).getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Review of your game" })).toBeNull());
    expect(calls.calls.filter((c) => c.command === "myPuzzlesSave")).toEqual([]);
  });

  it("is not offered for the free board, nor when you made no move, nor for a game loaded already over", async () => {
    backend();
    renderApp("/");
    await screen.findByTestId("board");
    // The computer (Black) mates at once: you never moved.
    act(() => {
      useGameStore.getState().startGame({ color: "white", level: 1 });
      useGameStore.setState((s) => ({
        game: newGame("k7/8/8/8/8/8/r5PP/7K b - - 0 1"),
        boardSync: s.boardSync + 1,
      }));
      const s = useGameStore.getState();
      s.applyComputerMove("a2a1", s.generation);
    });
    const card = await screen.findByRole("alertdialog");
    expect(within(card).queryByRole("button", { name: "Review this game" })).toBeNull();
    // A finished game loaded from the Games page: the card, but no review by itself.
    let finished = newGame(QUEEN_ATTACKED);
    for (const uci of ["b1c3", "e5d4"]) finished = playUci(finished, uci) ?? finished;
    act(() =>
      useGameStore.getState().loadGame({
        id: GAME_ID,
        game: { ...finished, resigned: "white" },
        mode: "vs_engine",
        playerColor: "white",
        level: 2,
        startedAt: 1,
      }),
    );
    expect(
      await within(await screen.findByRole("alertdialog")).findByRole("button", { name: "Review this game" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Review of your game" })).toBeNull();
    // The free board: no review.
    act(() => {
      useGameStore.getState().newBoard();
      useGameStore.setState((s) => ({
        game: newGame("7k/8/6Q1/8/8/8/8/K7 w - - 0 1"),
        boardSync: s.boardSync + 1,
      }));
      useGameStore.getState().tryMove("g6", "f7");
    });
    const draw = await screen.findByRole("alertdialog");
    expect(within(draw).getByRole("heading")).toHaveTextContent("Draw");
    expect(within(draw).queryByRole("button", { name: "Review this game" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Review of your game" })).toBeNull();
  });

  it("leaving the Play page closes the review", async () => {
    backend();
    renderApp("/");
    await blunderAndResign();
    await screen.findByRole("dialog", { name: "Review of your game" });
    act(() => useReviewStore.getState().close());
    await userEvent.click(within(screen.getByRole("navigation", { name: "Main" })).getByText("Games"));
    expect(useReviewStore.getState().phase).toBe("closed");
  });
});

describe("Puzzles → My puzzles", () => {
  const today = localDay();

  async function openMine() {
    renderApp("/puzzles");
    await userEvent.click(await screen.findByRole("tab", { name: /^My puzzles/ }));
  }

  it("with none yet, says how to get some", async () => {
    backend();
    await openMine();
    expect(await screen.findByTestId("my-puzzles-empty")).toHaveTextContent("No puzzles yet.");
    expect(screen.queryByTestId("nav-puzzles-due")).toBeNull();
  });

  it("opens the first due puzzle, records how it went with today's date, and says when it comes back", async () => {
    const calls = backend([
      forkPuzzle({ dueOn: today, stage: 4 }),
      personalPuzzle({ dueOn: "2999-01-01", stage: 2 }),
    ]);
    await openMine();
    expect(await screen.findByTestId("my-puzzle-feedback")).toHaveTextContent(
      "Your turn: find the win for White.",
    );
    expect(screen.getByTestId("my-puzzles-due")).toHaveTextContent("1");
    expect(screen.getByTestId("nav-puzzles-due")).toHaveTextContent("1");
    expect(screen.getByTestId("my-puzzles-summary")).toHaveTextContent(
      "1 due today · 2 to learn · 0 learned",
    );
    expect(screen.getByTestId("my-puzzle-source")).toHaveTextContent(
      "From your game of 10 Dec 2026 against Stockfish 19 · Level 3, move 1.",
    );
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "white");
    // Nc7+; the king's reply comes after a moment; then Nxa8.
    playOnBoard("b5", "c7");
    expect(screen.getByTestId("my-puzzle-feedback")).toHaveTextContent("Correct! Keep going.");
    await waitFor(() => expect(screen.getByTestId("my-puzzle-feedback")).toHaveTextContent("Your turn"), {
      timeout: 2000,
    });
    playOnBoard("c7", "a8");
    expect(screen.getByTestId("my-puzzle-feedback")).toHaveTextContent("Solved at the first try!");
    // Stage 4, solved: 35 days.
    await waitFor(() =>
      expect(screen.getByTestId("my-puzzle-next")).toHaveTextContent(/^It comes back in 35 days/),
    );
    const record = calls.calls.find((c) => c.command === "myPuzzlesRecord");
    expect(record?.args).toMatchObject({ id: forkPuzzle().id, result: "first_try", today });
    const timeMs = (record?.args as { timeMs?: number } | undefined)?.timeMs ?? -1;
    expect(timeMs).toBeGreaterThanOrEqual(0);
    expect(screen.getByTestId("my-puzzle-explanation")).toHaveTextContent(
      "Nc7+ was better: your winning chances went from 81% to 34%.",
    );
    await waitFor(() => expect(screen.queryByTestId("nav-puzzles-due")).toBeNull());
  });

  it("the hint shows the piece, then the move, on each move to find; the solution shown is stepped through", async () => {
    const calls = backend([forkPuzzle({ dueOn: today })]);
    await openMine();
    await screen.findByTestId("my-puzzle-feedback");
    const fen = () => screen.getByTestId("board").getAttribute("data-fen")?.split(" ")[0];
    // 1.Nc7+ forks the king on e8 and the rook on a8.
    await userEvent.click(screen.getByRole("button", { name: "Hint" }));
    expect(board.marked).toEqual(["b5"]);
    expect(screen.getByTestId("my-puzzle-hint")).toHaveTextContent("Hint: move your knight");
    await userEvent.click(screen.getByRole("button", { name: "Show where" }));
    expect(board.arrows).toContainEqual({ from: "b5", to: "c7", brush: "green" });
    expect(screen.getByTestId("my-puzzle-hint")).toHaveTextContent("Hint: Nc7+");
    expect(screen.getByRole("button", { name: "Show where" })).toBeDisabled();
    playOnBoard("b5", "c7");
    expect(board.marked).toEqual([]);
    expect(screen.queryByTestId("my-puzzle-hint")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("my-puzzle-feedback")).toHaveTextContent("Your turn"), {
      timeout: 2000,
    });
    // 1…Kd7, then the next move to find: the hint starts again.
    await userEvent.click(screen.getByRole("button", { name: "Hint" }));
    expect(board.marked).toEqual(["c7"]);
    expect(screen.queryByRole("list", { name: "Moves" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Solution" }));
    expect(screen.getByTestId("my-puzzle-feedback")).toHaveTextContent("Here is the solution.");
    expect(board.marked).toEqual([]);
    // The board stays where the solution starts (by hand: after 1.Nc7+ Kd7).
    expect(fen()).toBe("r7/2Nk2pp/8/8/8/8/6PP/4K3");
    const moves = within(screen.getByRole("list", { name: "Moves" }));
    expect(moves.getByRole("button", { name: "Kd7" })).toHaveAttribute("data-current");
    await userEvent.keyboard("{ArrowRight}");
    expect(fen()).toBe("N7/3k2pp/8/8/8/8/6PP/4K3"); // 2.Nxa8
    await userEvent.click(screen.getByRole("button", { name: "First move" }));
    expect(fen()).toBe("r3k3/6pp/8/1N6/8/8/6PP/4K3");
    await userEvent.click(moves.getByRole("button", { name: "Nc7+" }));
    expect(fen()).toBe("r3k3/2N3pp/8/8/8/8/6PP/4K3");
    // The solution shown counts as missed, as before.
    await waitFor(() =>
      expect(calls.calls.find((c) => c.command === "myPuzzlesRecord")?.args).toMatchObject({
        result: "missed",
      }),
    );
  });

  it("solved with the hint, the try is recorded as 'with a hint'", async () => {
    const calls = backend([forkPuzzle({ dueOn: today })]);
    await openMine();
    await screen.findByTestId("my-puzzle-feedback");
    await userEvent.click(screen.getByRole("button", { name: "Hint" }));
    await userEvent.click(screen.getByRole("button", { name: "Show where" }));
    playOnBoard("b5", "c7");
    await waitFor(() => expect(screen.getByTestId("my-puzzle-feedback")).toHaveTextContent("Your turn"), {
      timeout: 2000,
    });
    playOnBoard("c7", "a8");
    expect(screen.getByTestId("my-puzzle-feedback")).toHaveTextContent("Solved, with a hint.");
    await waitFor(() =>
      expect(calls.calls.find((c) => c.command === "myPuzzlesRecord")?.args).toMatchObject({
        result: "with_hint",
      }),
    );
    // Solved: the moves stay, the board at the end, a step back shows the move before.
    const moves = within(screen.getByRole("list", { name: "Moves" }));
    expect(moves.getByRole("button", { name: "Nxa8" })).toHaveAttribute("data-current");
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(moves.getByRole("button", { name: "Kd7" })).toHaveAttribute("data-current");
  });

  it("a safe-move puzzle asks the engine about a move off its list", async () => {
    const engine = new ScriptedAnalyser();
    // Black's view after 3.Qe2: -0.6 for White, 2.3% less than the best (-0.35): safe.
    engine.set("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/8/PPPPQPPP/RNB1KBNR b KQkq - 3 3", [line("g8f6", 60)]);
    setAnalyserFactory(() => engine);
    const calls = backend([personalPuzzle({ dueOn: today })]);
    await openMine();
    expect(await screen.findByTestId("my-puzzle-feedback")).toHaveTextContent(
      "Your turn: find a safe move for White.",
    );
    expect(screen.getByText("Black played 2… Nc6")).toBeInTheDocument();
    playOnBoard("h5", "e2");
    await waitFor(() =>
      expect(screen.getByTestId("my-puzzle-feedback")).toHaveTextContent("Solved at the first try!"),
    );
    expect(engine.requests.map((r) => [r.startFen, r.moves])).toEqual([[QUEEN_FEN, ["h5e2"]]]);
    await waitFor(() => expect(calls.calls.some((c) => c.command === "myPuzzlesRecord")).toBe(true));
  });

  it("a puzzle not due can be practised from the list; that try records nothing", async () => {
    const calls = backend([personalPuzzle({ dueOn: "2999-01-01", stage: 3 })]);
    await openMine();
    expect(await screen.findByTestId("my-puzzles-summary")).toHaveTextContent(
      "Nothing due today · 1 to learn · 0 learned",
    );
    await userEvent.click(
      within(screen.getByRole("navigation", { name: "Your puzzles" })).getByRole("button"),
    );
    expect(screen.getByText("Practice")).toBeInTheDocument();
    playOnBoard("f1", "c4");
    expect(screen.getByTestId("my-puzzle-feedback")).toHaveTextContent("Solved at the first try!");
    expect(screen.getByTestId("my-puzzle-next")).toHaveTextContent(/^Practice: it comes back in \d+ days/);
    expect(calls.calls.filter((c) => c.command === "myPuzzlesRecord")).toEqual([]);
  });

  it("See the game opens the game on the analysis board at the move played; a puzzle can be removed", async () => {
    const calls = backend([personalPuzzle({ dueOn: today, gameId: GAME_ID })]);
    // The game the puzzle came from: 1.e4 e5 2.Qh5 Nc6 3.Qxf7+ Kxf7.
    let game = newGame();
    for (const uci of ["e2e4", "e7e5", "d1h5", "b8c6", "h5f7", "e8f7"]) game = playUci(game, uci) ?? game;
    await mockCommandsSaveGame(game);
    await openMine();
    await screen.findByTestId("my-puzzle-feedback");
    await userEvent.click(screen.getByRole("button", { name: "Solution" }));
    expect(screen.getByTestId("my-puzzle-feedback")).toHaveTextContent("Here is the solution.");
    await waitFor(() =>
      expect(calls.calls.find((c) => c.command === "myPuzzlesRecord")?.args).toMatchObject({
        result: "missed",
      }),
    );
    expect(await screen.findByTestId("my-puzzle-next")).toHaveTextContent("It comes back tomorrow.");
    await userEvent.click(screen.getByRole("button", { name: "Remove this puzzle" }));
    await userEvent.click(screen.getByRole("button", { name: "Keep it" }));
    await userEvent.click(screen.getByRole("button", { name: "See the game" }));
    expect(await screen.findByRole("heading", { name: "Analysis" })).toBeInTheDocument();
    const board = useAnalysisBoard.getState();
    expect(movesTo(board.tree, board.current)).toEqual(["e2e4", "e7e5", "d1h5", "b8c6", "h5f7"]);
  });

  it("explains when the puzzles cannot be loaded", async () => {
    backend([], {
      myPuzzlesList: () => {
        throw { kind: "database", message: "database error: disk I/O" };
      },
    });
    await openMine();
    expect(
      await screen.findByText("Your puzzles could not be loaded: database error: disk I/O"),
    ).toBeInTheDocument();
  });

  /** Saves `game` in the mocked backend, as the autosave would. */
  async function mockCommandsSaveGame(game: ReturnType<typeof newGame>) {
    await commands.gamesSave({
      id: null,
      status: "finished",
      mode: "vs_engine",
      white: "You",
      black: "Stockfish 19 · Level 3",
      engineSetupJson: null,
      startFen: null,
      pgn: gameToPgn(game, { white: "You", black: "Stockfish 19 · Level 3" }, new Date(2026, 11, 10)),
      result: "0-1",
      termination: null,
      plyCount: game.moves.length,
    });
  }
});

// Keep the count fresh between tests.
beforeEach(() => useMyPuzzlesStore.setState({ dueCount: null, tab: "lichess" }));
