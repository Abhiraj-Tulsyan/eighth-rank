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
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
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
  syncToken: 0,
}));
vi.mock("@/features/board/Board", () => ({
  Board: (p: {
    fen: string;
    orientation: string;
    onMove(from: string, to: string): void;
    syncToken?: number;
    marked?: readonly string[];
    arrows?: readonly { from: string; to: string; brush: string }[];
    overlay?: ReactNode;
    footer?: ReactNode;
    aside?: ReactNode;
  }) => {
    board.onMove = p.onMove;
    board.marked = p.marked ?? [];
    board.arrows = p.arrows ?? [];
    board.syncToken = p.syncToken ?? 0;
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

  /** The rows of the list of your puzzles, in its order. */
  const rows = () => within(screen.getByRole("navigation", { name: "Your puzzles" })).getAllByRole("button");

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
    // Just solved: "now" is the moment in the game, so the move played there comes first.
    expect(screen.getByTestId("my-puzzle-explanation")).toHaveTextContent(
      /^In the game you played 1\. g3\. Nc7\+ was better\. You were winning, and now you are clearly worse\.$/,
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

  it("a learned puzzle can be practised, and the page does not say that it comes back", async () => {
    backend([personalPuzzle({ dueOn: null, learned: true, stage: 6 })]);
    await openMine();
    await screen.findByTestId("my-puzzles-summary");
    await userEvent.click(rows()[0] as HTMLElement);
    playOnBoard("f1", "c4");
    expect(screen.getByTestId("my-puzzle-next")).toHaveTextContent("Practice: you have learned this one.");
  });

  // "Due today" follows the learner's own clock (docs/database.md), also on a page left open.
  describe("left open past midnight", () => {
    const records = (calls: ReturnType<typeof backend>) =>
      calls.calls.filter((c) => c.command === "myPuzzlesRecord").map((c) => c.args);

    it("a puzzle due this morning is recorded, not practised", async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 28, 22, 0) });
      const calls = backend([personalPuzzle({ dueOn: "2026-12-29", stage: 2 })]);
      await openMine();
      expect(await screen.findByTestId("my-puzzles-summary")).toHaveTextContent("Nothing due today");
      vi.setSystemTime(new Date(2026, 11, 29, 9, 0));
      await userEvent.click(rows()[0] as HTMLElement);
      expect(screen.getByText("Due today")).toBeInTheDocument();
      playOnBoard("f1", "c4");
      await waitFor(() =>
        expect(screen.getByTestId("my-puzzle-next")).toHaveTextContent(/^It comes back in 7 days/),
      );
      expect(records(calls)).toMatchObject([{ result: "first_try", today: "2026-12-29" }]);
    });

    it("a puzzle left on the board is recorded on the day it is solved", async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 28, 22, 0) });
      const calls = backend([personalPuzzle({ dueOn: "2026-12-28", stage: 0 })]);
      await openMine();
      await screen.findByTestId("my-puzzle-feedback");
      vi.setSystemTime(new Date(2026, 11, 29, 9, 0));
      playOnBoard("f1", "c4");
      // Solved for the first time: back the next day, not on the day it was solved.
      await waitFor(() =>
        expect(screen.getByTestId("my-puzzle-next")).toHaveTextContent("It comes back tomorrow."),
      );
      expect(records(calls)).toMatchObject([{ result: "first_try", today: "2026-12-29" }]);
    });

    it("a puzzle opened as practice stays practice", async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 28, 23, 58) });
      const calls = backend([personalPuzzle({ dueOn: "2026-12-29", stage: 3 })]);
      await openMine();
      await screen.findByTestId("my-puzzles-summary");
      await userEvent.click(rows()[0] as HTMLElement);
      vi.setSystemTime(new Date(2026, 11, 29, 0, 2));
      await userEvent.click(screen.getByRole("button", { name: "Solution" }));
      expect(screen.getByTestId("my-puzzle-next")).toHaveTextContent(/^Practice/);
      expect(records(calls)).toEqual([]);
    });

    it("it stays practice, too, when the save of the puzzle before it ends after midnight", async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 28, 23, 59) });
      const solved = personalPuzzle({ dueOn: "2026-12-28", stage: 3 });
      let save = (_: PersonalPuzzle_Serialize) => {};
      const calls = backend([solved, forkPuzzle({ dueOn: "2026-12-29", stage: 3 })], {
        myPuzzlesRecord: () =>
          new Promise<PersonalPuzzle_Serialize>((resolve) => {
            save = resolve;
          }),
      });
      await openMine();
      await screen.findByTestId("my-puzzle-feedback");
      playOnBoard("f1", "c4");
      await userEvent.click(rows()[1] as HTMLElement);
      expect(screen.getByText("Practice")).toBeInTheDocument();
      vi.setSystemTime(new Date(2026, 11, 29, 0, 0, 2));
      await act(async () => save({ ...solved, stage: 4, dueOn: "2027-01-13" }));
      // The list knows that it is a new day; the puzzle on the board is still practice.
      await waitFor(() => expect(rows()[1]).toHaveTextContent("due today"));
      expect(screen.getByText("Practice")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Solution" }));
      expect(screen.getByTestId("my-puzzle-next")).toHaveTextContent(/^Practice/);
      expect(records(calls)).toHaveLength(1); // the first puzzle's
    });
  });

  it("a move the engine could not check goes back and does not count as wrong", async () => {
    /** Its process ends as soon as it is asked to think. */
    class CrashingEngine extends FakeEngineTransport {
      override async send(line: string): Promise<void> {
        if (line.startsWith("go")) return this.exit(1);
        return super.send(line);
      }
    }
    setAnalyserFactory(
      () => new EngineAnalyser({ engine: () => ({ id: 1 }), createTransport: () => new CrashingEngine() }),
    );
    const calls = backend([personalPuzzle({ dueOn: today, stage: 3 })]);
    await openMine();
    await screen.findByTestId("my-puzzle-feedback");
    const { syncToken } = board;
    playOnBoard("h5", "e2"); // not on the puzzle's list: the engine is asked
    expect(await screen.findByText(/^The engine could not check this move/)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("my-puzzle-feedback")).toHaveTextContent("Your turn: find a safe move"),
    );
    expect(board.syncToken).not.toBe(syncToken); // the board puts the queen back on h5
    playOnBoard("f1", "c4"); // the solution: solved a fourth time in a row
    await waitFor(() =>
      expect(screen.getByTestId("my-puzzle-next")).toHaveTextContent(/^It comes back in 16 days/),
    );
    expect(calls.calls.find((c) => c.command === "myPuzzlesRecord")?.args).toMatchObject({
      result: "first_try",
    });
  });

  it("says that a try was not saved, instead of saving for ever", async () => {
    backend([personalPuzzle({ dueOn: today })], {
      myPuzzlesRecord: () => {
        throw { kind: "database", message: "database error: database or disk is full" };
      },
    });
    await openMine();
    await screen.findByTestId("my-puzzle-feedback");
    playOnBoard("f1", "c4");
    expect(await screen.findByText(/^This try could not be saved/)).toBeInTheDocument();
    expect(screen.getByTestId("my-puzzle-next")).toHaveTextContent("This try was not saved.");
  });

  it("a slow save of one puzzle does not change what the next one says", async () => {
    const solved = personalPuzzle({ dueOn: today, stage: 5 }); // solved now: learned
    let save = (_: PersonalPuzzle_Serialize) => {};
    backend([solved, forkPuzzle({ dueOn: "2999-01-01", stage: 1 })], {
      myPuzzlesRecord: () =>
        new Promise<PersonalPuzzle_Serialize>((resolve) => {
          save = resolve;
        }),
    });
    await openMine();
    await screen.findByTestId("my-puzzle-feedback");
    playOnBoard("f1", "c4");
    expect(screen.getByTestId("my-puzzle-next")).toHaveTextContent("Saving…");
    await userEvent.click(rows()[1] as HTMLElement);
    await userEvent.click(screen.getByRole("button", { name: "Solution" }));
    await act(async () => save({ ...solved, stage: 6, learned: true, dueOn: null }));
    expect(screen.getByTestId("my-puzzle-next")).toHaveTextContent(/^Practice: it comes back in \d+ days/);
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

  it("See the game, read after My puzzles was left, changes neither the page nor the analysis board", async () => {
    let read = () => {};
    let kept = () => {};
    const written = new Promise<void>((done) => {
      kept = done;
    });
    backend([personalPuzzle({ dueOn: today, gameId: GAME_ID })]);
    await mockCommandsSaveGame(playUci(newGame(), "e2e4") ?? newGame());
    const row = await commands.gamesGet(GAME_ID);
    backend([personalPuzzle({ dueOn: today, gameId: GAME_ID })], {
      gamesGet: () =>
        new Promise((done) => {
          read = () => done(row);
          kept();
        }),
    });
    const { router } = renderApp("/puzzles");
    await userEvent.click(await screen.findByRole("tab", { name: /^My puzzles/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Solution" }));
    await userEvent.click(await screen.findByRole("button", { name: "See the game" }));
    await written;
    await userEvent.click(screen.getByRole("link", { name: /^Learn/ }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/learn/));
    await act(async () => read());
    await act(() => new Promise((later) => setTimeout(later, 20)));
    expect(router.state.location.pathname).toMatch(/^\/learn/);
    expect(useAnalysisBoard.getState().tree.nodes.size ?? 0).toBeLessThanOrEqual(1);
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
