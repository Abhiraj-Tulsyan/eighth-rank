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
import { longDate } from "@/features/myPuzzles/days";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/features/settings/settingsStore";
import type { CustomPuzzle_Serialize, MockCommandHandlers } from "@/lib/bindings";
import { mockAppCommands } from "@/test/appCommands";
import { MaterialEngineTransport } from "@/test/e2e/materialEngine";
import {
  BACK_RANK_FEN,
  HAND_EDITED_MADE_PUZZLE,
  madePuzzle,
  SAMPLE_MADE_PUZZLES,
  SCHOLAR_FEN,
} from "@/test/madePuzzleFixtures";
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

/**
 * A backend keeping your puzzles in memory. Rust checks only their shape; this
 * one also refuses what the rules refuse, so a test fails if the app ever sends
 * a puzzle its own check (puzzleProblem) should have stopped.
 */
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
  return mockAppCommands({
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

/** An item of the open "⋯" menu (Mantine's menus never finish opening in jsdom: they count as hidden). */
const menuItem = (name: string) => screen.findByRole("menuitem", { name, hidden: true });
/** A button of the delete confirmation ("Are you sure?": Keep, Delete side by side). */
const confirmButton = (name: string) =>
  within(screen.getByTestId("delete-confirm")).findByRole("button", { name, hidden: true });

describe("creating a puzzle", () => {
  it("from an empty board to a saved puzzle: the position fixed, the solution played with the engine's help, a name", async () => {
    const calls = backend();
    await openMadeByYou();
    expect(await screen.findByTestId("custom-puzzles-empty")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "New puzzle" }));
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
    // Open to try at once; then listed.
    expect(await screen.findByTestId("custom-puzzle-saved")).toHaveTextContent("Saved. Try it now.");
    expect(screen.getByTestId("custom-puzzle-name")).toHaveTextContent("Back-rank mate");
    expect(screen.getByTestId("puzzle-feedback")).toHaveTextContent(
      "Your turn: find the best move for White.",
    );
    move("a1", "a8");
    expect(screen.getByTestId("puzzle-feedback")).toHaveTextContent("Solved!");
    // The engine is no longer asked for anything.
    await waitFor(() => expect(useAnalysisStore.getState().board).toBeNull());
    await userEvent.click(screen.getByRole("button", { name: "Your puzzles" }));
    expect(screen.getByTestId("custom-puzzles-title")).toHaveTextContent("Your puzzles (1)");
    expect(screen.getByTestId("custom-puzzle-row")).toHaveTextContent("Back-rank mate");
    expect(screen.queryByTestId("custom-puzzle-saved")).toBeNull();
  });

  it("the help can be switched off: no eval bar, no lines, no marks, and the engine stops", async () => {
    backend();
    await openMadeByYou();
    await userEvent.click(await screen.findByRole("button", { name: "New puzzle" }));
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
    await userEvent.click(await screen.findByRole("button", { name: "New puzzle" }));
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
    await userEvent.click(await screen.findByRole("button", { name: "New puzzle" }));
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
    await userEvent.click(await screen.findByRole("button", { name: "New puzzle" }));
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
  it("are listed under a header with their count and New puzzle; one opens to solve, and goes back to the list", async () => {
    backend([...SAMPLE_MADE_PUZZLES]);
    await openMadeByYou();
    expect(await screen.findByTestId("custom-puzzles-title")).toHaveTextContent("Your puzzles (2)");
    const header = screen.getByTestId("custom-puzzles-header");
    expect(within(header).getByRole("button", { name: "New puzzle" })).toBeInTheDocument();
    const rows = await screen.findAllByTestId("custom-puzzle-row");
    const row = within(rows[0] as HTMLElement);
    expect(row.getByText("Back rank")).toBeInTheDocument();
    expect(row.getByText("Black to play · 2 moves")).toBeInTheDocument();
    expect(row.getByText(longDate(SAMPLE_MADE_PUZZLES[0]?.createdAt ?? 0))).toBeInTheDocument();
    expect(row.getByRole("button", { name: "Puzzle menu" })).toBeInTheDocument();
    // The list alone: the newest on the board, marked in the list; nothing to solve in the panel yet.
    expect(screen.getByTestId("board")).toHaveAttribute("data-fen", BACK_RANK_FEN);
    expect(rows[0]).toHaveAttribute("data-current");
    expect(screen.queryByTestId("puzzle-feedback")).toBeNull();
    expect(screen.queryByRole("button", { name: "Hint" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Your puzzles" })).toBeNull();

    // The older one opens: back to the list, its menu, its name, side and task; no New puzzle here.
    await userEvent.click(screen.getByRole("button", { name: "Mate on f7" }));
    expect(screen.getByRole("button", { name: "Your puzzles" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Puzzle menu" })).toBeInTheDocument();
    expect(screen.getByTestId("custom-puzzle-name")).toHaveTextContent("Mate on f7");
    expect(screen.getByText("White to play")).toBeInTheDocument();
    expect(screen.getByTestId("puzzle-feedback")).toHaveTextContent(
      "Your turn: find the best move for White.",
    );
    expect(screen.getByRole("button", { name: "Hint" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show solution" })).toBeInTheDocument();
    expect(screen.getByTestId("custom-puzzle-note")).toHaveTextContent("Scholar's mate");
    expect(screen.queryByRole("button", { name: "New puzzle" })).toBeNull();
    expect(screen.queryByTestId("custom-puzzle-row")).toBeNull();
    expect(screen.getByTestId("board")).toHaveAttribute("data-fen", SCHOLAR_FEN);

    // Shown, then back: the list again, with the board back at the puzzle's start.
    await userEvent.click(screen.getByRole("button", { name: "Show solution" }));
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByTestId("board")).not.toHaveAttribute("data-fen", SCHOLAR_FEN);
    await userEvent.click(screen.getByRole("button", { name: "Your puzzles" }));
    expect(screen.getAllByTestId("custom-puzzle-row")).toHaveLength(2);
    expect(screen.getAllByTestId("custom-puzzle-row")[1]).toHaveAttribute("data-current");
    expect(screen.getByTestId("board")).toHaveAttribute("data-fen", SCHOLAR_FEN);
    expect(screen.queryByTestId("puzzle-feedback")).toBeNull();
    // Opened again, it starts afresh.
    await userEvent.click(screen.getByRole("button", { name: "Mate on f7" }));
    expect(screen.getByTestId("puzzle-feedback")).toHaveTextContent(
      "Your turn: find the best move for White.",
    );

    // The header's New puzzle opens the editor on an empty board; Cancel comes back to the list.
    await userEvent.click(screen.getByRole("button", { name: "Your puzzles" }));
    await userEvent.click(
      within(screen.getByTestId("custom-puzzles-header")).getByRole("button", { name: "New puzzle" }),
    );
    expect(screen.getByTestId("editor-step")).toHaveTextContent("Step 1 of 2");
    expect(screen.getByTestId("editor-fen")).toHaveTextContent("8/8/8/8/8/8/8/8 w - - 0 1");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByTestId("custom-puzzles-title")).toHaveTextContent("Your puzzles (2)");
  });

  it("in the list, a move on the board opens the puzzle it shows, and counts", async () => {
    backend([...SAMPLE_MADE_PUZZLES]);
    await openMadeByYou();
    await screen.findAllByTestId("custom-puzzle-row");
    expect(screen.getByTestId("board")).toHaveAttribute("data-fen", BACK_RANK_FEN);
    move("d8", "d1");
    expect(screen.getByTestId("custom-puzzle-name")).toHaveTextContent("Back rank");
    expect(screen.getByTestId("puzzle-feedback")).toHaveTextContent("Correct! Keep going.");
  });

  it("each row's menu edits that puzzle (Cancel goes back to the list) or deletes it after asking", async () => {
    const calls = backend([...SAMPLE_MADE_PUZZLES]);
    await openMadeByYou();
    const older = () => within(screen.getAllByTestId("custom-puzzle-row")[1] as HTMLElement);
    await waitFor(() => expect(screen.getAllByTestId("custom-puzzle-row")).toHaveLength(2));
    await userEvent.click(older().getByRole("button", { name: "Puzzle menu" }));
    await userEvent.click(await menuItem("Edit"));
    expect(screen.getByLabelText(/^Name/)).toHaveValue("Mate on f7");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByTestId("custom-puzzles-title")).toHaveTextContent("Your puzzles (2)");
    expect(screen.queryByTestId("puzzle-feedback")).toBeNull();

    await userEvent.click(older().getByRole("button", { name: "Puzzle menu" }));
    await userEvent.click(await menuItem("Delete"));
    expect(await screen.findByText("Are you sure?")).toBeInTheDocument();
    await userEvent.click(await confirmButton("Keep"));
    expect(screen.getAllByTestId("custom-puzzle-row")).toHaveLength(2);
    await userEvent.click(older().getByRole("button", { name: "Puzzle menu" }));
    await userEvent.click(await menuItem("Delete"));
    await userEvent.click(await confirmButton("Delete"));
    await waitFor(() => expect(screen.getAllByTestId("custom-puzzle-row")).toHaveLength(1));
    expect(screen.getByTestId("custom-puzzle-row")).toHaveTextContent("Back rank");
    expect(screen.getByTestId("custom-puzzles-title")).toHaveTextContent("Your puzzles (1)");
    expect(calls.calls.filter((c) => c.command === "customPuzzlesDelete").map((c) => c.args)).toEqual([
      { id: SAMPLE_MADE_PUZZLES[1]?.id },
    ]);
  });

  it("with none yet: a friendly line and New puzzle, which opens the editor; Cancel comes back", async () => {
    backend();
    await openMadeByYou();
    const empty = await screen.findByTestId("custom-puzzles-empty");
    expect(empty).toHaveTextContent("No puzzles yet.");
    expect(screen.getByTestId("custom-puzzles-title")).toHaveTextContent(/^Your puzzles$/);
    // One New puzzle button, in the friendly line (none in the header).
    expect(screen.getAllByRole("button", { name: "New puzzle" })).toHaveLength(1);
    expect(within(screen.getByTestId("custom-puzzles-header")).queryByRole("button")).toBeNull();
    await userEvent.click(within(empty).getByRole("button", { name: "New puzzle" }));
    expect(screen.getByTestId("editor-step")).toHaveTextContent("Step 1 of 2");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByTestId("custom-puzzles-empty")).toBeInTheDocument();
  });

  it("the Puzzles tabs keep their whole names, with My puzzles' due count", async () => {
    backend([], { myPuzzlesDueCount: () => 3 });
    await openMadeByYou();
    expect(await screen.findByTestId("my-puzzles-due")).toHaveTextContent("3");
    expect(screen.getByTestId("my-puzzles-due")).toHaveAttribute("aria-label", "3 due today");
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Lichess puzzles",
      "My puzzles3",
      "Made by you",
    ]);
    expect(screen.getByRole("tab", { name: "Made by you" })).toHaveAttribute("aria-selected", "true");
  });

  it("are listed newest first; one is tried with its reply played for you, the solution shown on request", async () => {
    backend([...SAMPLE_MADE_PUZZLES]);
    await openMadeByYou();
    const rows = await screen.findAllByTestId("custom-puzzle-row");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("Back rankBlack to play · 2 moves"),
      expect.stringContaining("Mate on f7White to play · 1 move"),
    ]);
    await userEvent.click(within(rows[0] as HTMLElement).getByRole("button", { name: "Back rank" }));
    expect(screen.getByTestId("custom-puzzle-name")).toHaveTextContent("Back rank");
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

  it("are changed and deleted from the open puzzle's menu (deleting asks first)", async () => {
    const calls = backend([madePuzzle()]);
    await openMadeByYou();
    await userEvent.click(await screen.findByRole("button", { name: "Mate on f7" }));
    expect(screen.getByTestId("custom-puzzle-note")).toHaveTextContent("Scholar's mate");
    await userEvent.click(screen.getByRole("button", { name: "Puzzle menu" }));
    await userEvent.click(await menuItem("Edit"));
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

    // Edit, then Cancel: back to the puzzle, still open.
    await userEvent.click(screen.getByRole("button", { name: "Puzzle menu" }));
    await userEvent.click(await menuItem("Edit"));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByTestId("custom-puzzle-name")).toHaveTextContent("Scholar's mate");

    await userEvent.click(screen.getByRole("button", { name: "Puzzle menu" }));
    await userEvent.click(await menuItem("Delete"));
    expect(await screen.findByText("Are you sure?")).toBeInTheDocument();
    await userEvent.click(await confirmButton("Keep"));
    expect(calls.calls.filter((c) => c.command === "customPuzzlesDelete")).toHaveLength(0);
    expect(screen.getByTestId("custom-puzzle-name")).toHaveTextContent("Scholar's mate");
    await userEvent.click(screen.getByRole("button", { name: "Puzzle menu" }));
    // Opened again, the menu asks nothing until Delete is chosen.
    expect(screen.queryByText("Are you sure?")).toBeNull();
    await userEvent.click(await menuItem("Delete"));
    await userEvent.click(await confirmButton("Delete"));
    // Gone: back to the list, now empty.
    expect(await screen.findByTestId("custom-puzzles-empty")).toBeInTheDocument();
    expect(calls.calls.filter((c) => c.command === "customPuzzlesDelete").map((c) => c.args)).toEqual([
      { id: madePuzzle().id },
    ]);
  });

  it("one this version cannot use says why, and can only be deleted", async () => {
    backend([madePuzzle({ problem: "It was made with a newer version of 8th Rank.", format: 2 })]);
    await openMadeByYou();
    await userEvent.click(await screen.findByRole("button", { name: "Mate on f7" }));
    expect(screen.getByTestId("custom-puzzle-problem")).toHaveTextContent(
      "This puzzle cannot be opened. It was made with a newer version of 8th Rank.",
    );
    expect(screen.queryByTestId("puzzle-feedback")).toBeNull();
    expect(screen.queryByRole("button", { name: "Hint" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Puzzle menu" }));
    expect(await menuItem("Delete")).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Edit", hidden: true })).toBeNull();
  });

  it("one against the rules, which Rust reads without a problem (it checks the shape only), says why and can only be deleted", async () => {
    const calls = backend([HAND_EDITED_MADE_PUZZLE]);
    await openMadeByYou();
    await userEvent.click(await screen.findByRole("button", { name: "Edited by hand" }));
    // FIDE 3.7.3.1: en passant on d6 only right after a Black pawn went d7-d5; no pawn stands on d5.
    expect(screen.getByTestId("custom-puzzle-problem")).toHaveTextContent(
      "This puzzle cannot be opened. It is damaged: Its FEN allows en passant on d6, but no Black pawn has just moved two squares past it.",
    );
    expect(screen.queryByTestId("puzzle-feedback")).toBeNull();
    expect(screen.queryByRole("button", { name: "Hint" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Puzzle menu" }));
    expect(await menuItem("Delete")).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Edit", hidden: true })).toBeNull();
    await userEvent.click(await menuItem("Delete"));
    await userEvent.click(await confirmButton("Delete"));
    expect(await screen.findByTestId("custom-puzzles-empty")).toBeInTheDocument();
    expect(calls.calls.filter((c) => c.command === "customPuzzlesDelete").map((c) => c.args)).toEqual([
      { id: HAND_EDITED_MADE_PUZZLE.id },
    ]);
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
