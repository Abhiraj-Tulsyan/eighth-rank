/**
 * Puzzles → Made by you, in the whole app: the real routes, stores and
 * components; the Rust backend mocked through the generated bindings (with
 * the same checks as db/custom_puzzles.rs); the engine the browser tests'
 * material engine (it sees a mate in one). chessground has no layout in
 * jsdom, so both boards are replaced by stand-ins that keep what the page gave
 * them, and a test moves or places pieces by calling the page's own handlers.
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setTransportFactory } from "@/engine/engineStore";
import { useAnalysisStore } from "@/features/analysis/analysis";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/features/settings/settingsStore";
import { type CustomPuzzle_Serialize, type MockCommandHandlers, mockCommands } from "@/lib/bindings";
import { MaterialEngineTransport } from "@/test/e2e/materialEngine";
import { BACK_RANK_FEN, madePuzzle, SAMPLE_MADE_PUZZLES } from "@/test/madePuzzleFixtures";
import { renderApp } from "@/test/render";
import { useCustomPuzzlesStore } from "./customPuzzlesStore";
import { puzzleProblem } from "./puzzleFormat";

const board = vi.hoisted(() => ({
  onMove: null as null | ((from: string, to: string) => void),
  fen: "",
}));
vi.mock("@/features/board/Board", () => ({
  Board: (p: {
    fen: string;
    orientation: string;
    onMove(from: string, to: string): void;
    aside?: ReactNode;
    badges?: readonly { square: string; name: string }[];
  }) => {
    board.onMove = p.onMove;
    board.fen = p.fen;
    return (
      <div data-testid="board" data-orientation={p.orientation} data-fen={p.fen}>
        {p.aside}
        {(p.badges ?? []).map((b) => (
          <span key={b.square} data-testid="board-badge" data-quality={b.name} />
        ))}
      </div>
    );
  },
}));

const editor = vi.hoisted(() => ({
  onChange: null as null | ((placement: Record<string, string>) => void),
  onPlace: null as null | ((square: string) => void),
  onPick: null as null | ((code: string | null) => void),
}));
vi.mock("./EditorBoard", () => ({
  EditorBoard: (p: {
    placement: Record<string, string>;
    orientation: string;
    picked: string | null;
    onChange(placement: Record<string, string>): void;
    onPlace(square: string): void;
    onPick(code: string | null): void;
    tools?: ReactNode;
  }) => {
    editor.onChange = p.onChange;
    editor.onPlace = p.onPlace;
    editor.onPick = p.onPick;
    return (
      <div data-testid="editor-board" data-orientation={p.orientation} data-picked={p.picked ?? ""}>
        {p.tools && <div data-testid="editor-tools">{p.tools}</div>}
      </div>
    );
  },
}));

const move = (from: string, to: string) => act(() => board.onMove?.(from, to));

/** A backend keeping your puzzles in memory, checking them as Rust does. */
function backend(puzzles: CustomPuzzle_Serialize[] = [], overrides: Partial<MockCommandHandlers> = {}) {
  const stored = new Map<string, string>();
  const made = new Map(puzzles.map((p) => [p.id, p]));
  let next = 1;
  const keep = (input: Parameters<MockCommandHandlers["customPuzzlesCreate"]>[0]["puzzle"], id: string) => {
    const problem = puzzleProblem(input.fen, input.solution.line);
    if (problem) throw { kind: "invalidInput", message: `invalid input: ${problem}` };
    const old = made.get(id);
    const p: CustomPuzzle_Serialize = {
      id,
      format: 1,
      name: input.name,
      note: input.note ?? null,
      fen: input.fen,
      side: input.fen.split(" ")[1] === "b" ? "black" : "white",
      solution: input.solution,
      createdAt: old?.createdAt ?? 1765000000000 + next,
      updatedAt: 1765000000000 + next,
      problem: null,
    };
    made.set(id, p);
    return p;
  };
  return mockCommands({
    appInfo: () => ({
      version: "0.1.0",
      dataDir: "/data/org.eighthrank.chess",
      database: { ok: true, schemaVersion: 5, migratedFrom: null, backupPath: null, error: null },
    }),
    settingsGetAll: () => [...stored].map(([key, valueJson]) => ({ key, valueJson })),
    settingsSet: ({ key, valueJson }) => {
      stored.set(key, valueJson);
      return null;
    },
    enginesList: () => [
      { id: 1, name: "Stockfish 19", path: "bundled:stockfish", isBundled: true, optionsJson: "{}" },
    ],
    gamesLatestUnfinished: () => null,
    gamesList: () => [],
    myPuzzlesList: () => [],
    myPuzzlesDueCount: () => 0,
    puzzlesNext: () => null,
    puzzlesThemes: () => [],
    puzzlesStats: ({ levels }) => levels.map(() => ({ total: 0, solved: 0 })),
    customPuzzlesList: () => [...made.values()].sort((a, b) => b.createdAt - a.createdAt),
    customPuzzlesCreate: ({ puzzle }) => keep(puzzle, `made-${next++}`),
    customPuzzlesUpdate: ({ id, puzzle }) => {
      if (!made.has(id)) throw { kind: "notFound", message: `not found: puzzle ${id}` };
      next++;
      return keep(puzzle, id);
    },
    customPuzzlesDelete: ({ id }) => made.delete(id),
    ...overrides,
  });
}

beforeEach(() => {
  setTransportFactory(() => new MaterialEngineTransport());
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, loaded: false, saveError: null });
});

async function openMadeByYou() {
  renderApp("/puzzles");
  await userEvent.click(await screen.findByRole("tab", { name: "Made by you" }));
}

describe("creating a puzzle", () => {
  it("from an empty board to a saved puzzle: the position fixed, the solution played with the engine's help, a name", async () => {
    const calls = backend();
    await openMadeByYou();
    expect(await screen.findByTestId("custom-puzzles-empty")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Create a puzzle" }));
    const problems = await screen.findByTestId("editor-problems");
    expect(
      within(problems)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Put a white king on the board.", "Put a black king on the board."]);
    const next = screen.getByRole("button", { name: "Next: play the solution" });
    expect(next).toBeDisabled();

    // Picked in the palette, a piece goes on the squares clicked.
    act(() => editor.onPick?.("K"));
    expect(screen.getByTestId("editor-board")).toHaveAttribute("data-picked", "K");
    expect(screen.getByTestId("editor-picked")).toHaveTextContent("Clicks put a white king on the board");
    act(() => editor.onPlace?.("g1"));
    await userEvent.click(within(screen.getByTestId("editor-picked")).getByRole("button", { name: "Stop" }));
    expect(screen.getByTestId("editor-board")).toHaveAttribute("data-picked", "");
    // Dragged on: the board reports the pieces.
    act(() => editor.onChange?.({ g1: "K", h8: "k", g7: "p", h7: "p", a1: "R" }));
    expect(screen.getByTestId("editor-ready")).toHaveTextContent("The position is ready.");
    expect(screen.getByTestId("editor-fen")).toHaveTextContent("7k/6pp/8/8/8/8/8/R5K1 w - - 0 1");
    await userEvent.click(next);

    // The engine helps: the eval bar, its lines, and a mark on each move once judged.
    expect(await screen.findByTestId("eval-bar")).toBeInTheDocument();
    expect(await screen.findAllByTestId("engine-line")).not.toHaveLength(0);
    expect(screen.getByTestId("solution-problem")).toHaveTextContent(
      "Play the solution on the board, starting with White's move.",
    );
    move("a1", "a8");
    const solution = await screen.findByTestId("solution-moves");
    expect(solution).toHaveTextContent("1.Ra8#");
    // Mate in one: nothing beats mating, the best move.
    await waitFor(() =>
      expect(within(solution).getByTestId("move-quality")).toHaveAttribute("data-quality", "best"),
    );
    expect(screen.getByTestId("board-badge")).toHaveAttribute("data-quality", "best");

    await userEvent.type(screen.getByLabelText(/^Name/), "Back-rank mate");
    await userEvent.type(screen.getByLabelText(/^Note/), "Look at the back rank.");
    await userEvent.click(screen.getByRole("button", { name: "Save puzzle" }));
    expect(calls.calls.filter((c) => c.command === "customPuzzlesCreate").map((c) => c.args)).toEqual([
      {
        puzzle: {
          name: "Back-rank mate",
          note: "Look at the back rank.",
          fen: "7k/6pp/8/8/8/8/8/R5K1 w - - 0 1",
          solution: { v: 1, line: ["a1a8"] },
        },
      },
    ]);
    // Listed, and on the board to try.
    expect(await screen.findByTestId("custom-puzzle-saved")).toHaveTextContent("Saved. Try it now.");
    expect(screen.getByTestId("custom-puzzle-row")).toHaveTextContent("Back-rank mate");
    expect(screen.getByTestId("puzzle-feedback")).toHaveTextContent(
      "Your turn: find the best move for White.",
    );
    move("a1", "a8");
    expect(screen.getByTestId("puzzle-feedback")).toHaveTextContent("Solved!");
    // The engine is no longer asked for anything.
    await waitFor(() => expect(useAnalysisStore.getState().board).toBeNull());
  });

  it("the help can be switched off: no eval bar, no lines, no marks, and the engine stops", async () => {
    backend();
    await openMadeByYou();
    await userEvent.click(await screen.findByRole("button", { name: "Create a puzzle" }));
    act(() => editor.onChange?.({ g1: "K", h8: "k", g7: "p", h7: "p", a1: "R" }));
    await userEvent.click(screen.getByRole("button", { name: "Next: play the solution" }));
    await screen.findByTestId("eval-bar");
    expect(useAnalysisStore.getState().viewers).toBe(1);
    for (const name of ["Eval bar", "Engine lines", "Move marks"]) {
      await userEvent.click(screen.getByRole("switch", { name }));
    }
    expect(screen.queryByTestId("eval-bar")).toBeNull();
    expect(screen.queryByTestId("engine-lines")).toBeNull();
    move("a1", "a8");
    expect(await screen.findByTestId("solution-moves")).toHaveTextContent("1.Ra8#");
    expect(screen.queryByTestId("move-quality")).toBeNull();
    expect(useAnalysisStore.getState().viewers).toBe(0);
    expect(useAnalysisStore.getState().board).toBeNull();
    await userEvent.click(screen.getByRole("switch", { name: "Eval bar" }));
    expect(useAnalysisStore.getState().viewers).toBe(1);
  });

  it("a pawn reaching the last rank asks which piece; the solution must end with the solver's move", async () => {
    backend();
    await openMadeByYou();
    await userEvent.click(await screen.findByRole("button", { name: "Create a puzzle" }));
    await userEvent.type(
      screen.getByRole("textbox", { name: "FEN" }),
      "8/4P1k1/8/8/8/8/6K1/8 w - - 0 60{Enter}",
    );
    await userEvent.click(screen.getByRole("button", { name: "Next: play the solution" }));
    move("e7", "e8");
    await userEvent.click(await screen.findByRole("button", { name: "Promote to rook" }));
    expect(screen.getByTestId("solution-moves")).toHaveTextContent("60.e8=R");
    move("g7", "f7");
    expect(screen.getByTestId("solution-problem")).toHaveTextContent(
      "End the solution with White's move: play White's next move, or take back Black's last one.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Save puzzle" }));
    expect(screen.getByTestId("editor-error")).toHaveTextContent("End the solution with White's move");
    await userEvent.click(screen.getByRole("button", { name: "Take back" }));
    expect(screen.queryByTestId("solution-problem")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Start again" }));
    expect(screen.getByTestId("solution-empty")).toBeInTheDocument();
    // A knight instead: king and knight cannot mate (FIDE 5.2.2), so the game, and the line, end there.
    move("e7", "e8");
    await userEvent.click(await screen.findByRole("button", { name: "Promote to knight" }));
    expect(screen.getByTestId("solution-moves")).toHaveTextContent("60.e8=N+");
    move("g7", "f8");
    expect(screen.getByTestId("solution-moves").querySelectorAll("li")).toHaveLength(1);
  });

  it("sets up the position with the controls: clear and flip under the board, a FEN, side to play, castling, en passant", async () => {
    backend();
    await openMadeByYou();
    await userEvent.click(await screen.findByRole("button", { name: "Create a puzzle" }));
    const fen = () => screen.getByTestId("editor-fen").textContent;
    // No "Starting position" button (owner: never needed for a puzzle); Clear and Flip sit under the board.
    expect(screen.queryByRole("button", { name: "Starting position" })).not.toBeInTheDocument();
    const tools = screen.getByTestId("editor-tools");
    const input = screen.getByRole("textbox", { name: "FEN" });
    await userEvent.type(input, "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1{Enter}");
    expect(fen()).toBe("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
    expect(screen.getByTestId("editor-ready")).toBeInTheDocument();
    await userEvent.click(within(tools).getByRole("button", { name: "Flip board" }));
    expect(screen.getByTestId("editor-board")).toHaveAttribute("data-orientation", "black");
    await userEvent.click(within(tools).getByRole("button", { name: "Clear board" }));
    expect(fen()).toBe("8/8/8/8/8/8/8/8 w - - 0 1");

    await userEvent.type(input, "nonsense");
    await userEvent.click(screen.getByRole("button", { name: "Load" }));
    expect(
      screen.getByText("That FEN cannot be read: the pieces (its first part) cannot be read."),
    ).toBeInTheDocument();
    await userEvent.clear(input);
    await userEvent.type(input, "r3k2r/8/8/3pP3/8/8/8/R3K2R w KQkq - 0 20{Enter}");
    expect(fen()).toBe("r3k2r/8/8/3pP3/8/8/8/R3K2R w KQkq - 0 20");
    expect(input).toHaveValue("");
    await userEvent.click(screen.getByRole("checkbox", { name: "Black can castle long (O-O-O)" }));
    await userEvent.click(
      screen.getByRole("checkbox", {
        name: "Black's last move was d7–d5: White may take it en passant on d6",
      }),
    );
    expect(fen()).toBe("r3k2r/8/8/3pP3/8/8/8/R3K2R w KQk d6 0 20");
    await userEvent.click(
      screen.getByRole("checkbox", {
        name: "Black's last move was d7–d5: White may take it en passant on d6",
      }),
    );
    expect(fen()).toBe("r3k2r/8/8/3pP3/8/8/8/R3K2R w KQk - 0 20");
    await userEvent.click(screen.getByText("Black to play"));
    expect(fen()).toBe("r3k2r/8/8/3pP3/8/8/8/R3K2R b KQk - 0 20");
  });

  it("is kept while another tab is open, and Cancel asks before leaving it", async () => {
    backend();
    await openMadeByYou();
    await userEvent.click(await screen.findByRole("button", { name: "Create a puzzle" }));
    act(() => editor.onChange?.({ e1: "K" }));
    await userEvent.click(screen.getByRole("tab", { name: "Lichess puzzles" }));
    expect(screen.queryByTestId("puzzle-editor")).toBeNull();
    await userEvent.click(screen.getByRole("tab", { name: "Made by you" }));
    expect(await screen.findByTestId("editor-fen")).toHaveTextContent("8/8/8/8/8/8/8/4K3 w - - 0 1");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await userEvent.click(screen.getByRole("button", { name: "Leave" }));
    expect(await screen.findByTestId("custom-puzzles-empty")).toBeInTheDocument();
    expect(useCustomPuzzlesStore.getState().draft).toBeNull();
  });
});

describe("the puzzles you made", () => {
  it("are listed newest first; one is tried with its reply played for you, the solution shown on request", async () => {
    backend([...SAMPLE_MADE_PUZZLES]);
    await openMadeByYou();
    const rows = await screen.findAllByTestId("custom-puzzle-row");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("Back rankBlack to play · 2 moves"),
      expect.stringContaining("Mate on f7White to play · 1 move"),
    ]);
    await userEvent.click(rows[0] as HTMLElement);
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    expect(screen.getByTestId("board")).toHaveAttribute("data-fen", BACK_RANK_FEN);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    move("d8", "d7");
    expect(screen.getByTestId("puzzle-feedback")).toHaveTextContent("That's not the move. Try again.");
    move("d8", "d1");
    expect(screen.getByTestId("puzzle-feedback")).toHaveTextContent("Correct! Keep going.");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(screen.getByTestId("puzzle-last-move")).toHaveTextContent("White played 31. Re1");
    move("d1", "e1");
    expect(screen.getByTestId("puzzle-feedback")).toHaveTextContent(
      "Done, but with a mistake: it does not count as solved.",
    );
    vi.useRealTimers();
    // Over: its moves to go back through. By hand: 30…Rd1+ 31.Re1 Rxe1#.
    const moves = () => within(screen.getByRole("list", { name: "Moves" }));
    expect(screen.getByTestId("board")).toHaveAttribute(
      "data-fen",
      expect.stringMatching(/^6k1\/5ppp\/8\/8\/8\/8\/5PPP\/4r1K1 /),
    );
    expect(moves().getByRole("button", { name: "Rxe1#" })).toHaveAttribute("data-current");
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByTestId("board")).toHaveAttribute(
      "data-fen",
      expect.stringMatching(/^6k1\/5ppp\/8\/8\/8\/8\/5PPP\/3rR1K1 /),
    );
    expect(moves().getByRole("button", { name: "Re1" })).toHaveAttribute("data-current");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByTestId("puzzle-feedback")).toHaveTextContent(
      "Your turn: find the best move for Black.",
    );
    expect(screen.queryByRole("list", { name: "Moves" })).toBeNull();
    expect(screen.getByTestId("board")).toHaveAttribute("data-fen", BACK_RANK_FEN);
    // The hint: the rook on d8, then its move.
    await userEvent.click(screen.getByRole("button", { name: "Hint" }));
    expect(screen.getByTestId("puzzle-hint")).toHaveTextContent("Hint: move your rook");
    await userEvent.click(screen.getByRole("button", { name: "Show where" }));
    expect(screen.getByTestId("puzzle-hint")).toHaveTextContent("Hint: Rd1+");
    await userEvent.click(screen.getByRole("button", { name: "Show solution" }));
    expect(screen.getByTestId("puzzle-feedback")).toHaveTextContent("Here is the solution.");
    // The board stays at the puzzle's position; the solution is stepped through.
    expect(screen.getByTestId("board")).toHaveAttribute("data-fen", BACK_RANK_FEN);
    expect(
      moves()
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Rd1+", "Re1", "Rxe1#"]);
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByTestId("board")).toHaveAttribute(
      "data-fen",
      expect.stringMatching(/^6k1\/5ppp\/8\/8\/8\/4R3\/5PPP\/3r2K1 /),
    );
    await userEvent.click(moves().getByRole("button", { name: "Rxe1#" }));
    expect(screen.getByTestId("board")).toHaveAttribute(
      "data-fen",
      expect.stringMatching(/^6k1\/5ppp\/8\/8\/8\/8\/5PPP\/4r1K1 /),
    );
  });

  it("are changed and deleted (after asking)", async () => {
    const calls = backend([madePuzzle()]);
    await openMadeByYou();
    await userEvent.click(await screen.findByTestId("custom-puzzle-row"));
    expect(screen.getByTestId("custom-puzzle-note")).toHaveTextContent("Scholar's mate");
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByTestId("editor-step")).toHaveTextContent("Step 2 of 2");
    const name = screen.getByLabelText(/^Name/);
    expect(name).toHaveValue("Mate on f7");
    await userEvent.clear(name);
    await userEvent.type(name, "Scholar's mate");
    // Back to the position: the same position keeps the solution.
    await userEvent.click(screen.getByRole("button", { name: "Change the position" }));
    await userEvent.click(screen.getByRole("button", { name: "Next: play the solution" }));
    expect(screen.getByTestId("solution-moves")).toHaveTextContent("4.Qxf7#");
    await userEvent.click(screen.getByRole("button", { name: "Save puzzle" }));
    expect(await screen.findByTestId("custom-puzzle-name")).toHaveTextContent("Scholar's mate");
    expect(calls.calls.filter((c) => c.command === "customPuzzlesUpdate")).toHaveLength(1);

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByText("Delete this puzzle for good?")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(screen.getByTestId("custom-puzzle-row")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(await screen.findByTestId("custom-puzzles-empty")).toBeInTheDocument();
  });

  it("one this version cannot use says why, and can only be deleted", async () => {
    backend([madePuzzle({ problem: "It was made with a newer version of 8th Rank.", format: 2 })]);
    await openMadeByYou();
    await userEvent.click(await screen.findByTestId("custom-puzzle-row"));
    expect(screen.getByTestId("custom-puzzle-problem")).toHaveTextContent(
      "This puzzle cannot be opened. It was made with a newer version of 8th Rank.",
    );
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByTestId("puzzle-feedback")).toBeNull();
    expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
  });

  it("say so when they cannot be loaded", async () => {
    backend([], {
      customPuzzlesList: () => {
        throw { kind: "databaseTooNew", message: "saved by a newer version" };
      },
    });
    await openMadeByYou();
    expect(
      await screen.findByText("Your puzzles could not be loaded: saved by a newer version"),
    ).toBeInTheDocument();
  });
});
