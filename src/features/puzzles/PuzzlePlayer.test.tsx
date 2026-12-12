/**
 * The shared puzzle player on its own (the hook and its board, feedback and
 * move list), as Puzzles → Lichess puzzles, Made by you and Learn → Tactics
 * and mates use it: the two-step hint on every move to find, and the moves of
 * a finished puzzle to step through. Positions are worked out by hand from the
 * moves (FIDE Laws, article 3) and lichess's published solutions.
 */
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { describe, expect, it, vi } from "vitest";
import { hintButtonLabel } from "@/features/game/hint";
import { setAudioBackend } from "@/features/sound/player";
import type { Puzzle } from "@/lib/bindings";
import { LICHESS_00008, TWO_MATES } from "@/test/e2e/puzzleFixtures";
import { BACK_RANK_FEN } from "@/test/madePuzzleFixtures";
import { renderWithMantine } from "@/test/render";
import { PuzzleBoard, PuzzleFeedback, PuzzleSteps, REPLY_DELAY_MS, usePuzzlePlay } from "./PuzzlePlayer";
import { type PuzzleOpening, solvedAtFirstTry } from "./puzzleSession";

/** chessground has no layout in jsdom: the board keeps what the player gave it. */
const board = vi.hoisted(() => ({
  fen: "",
  lastMove: undefined as readonly string[] | undefined,
  check: false as string | false,
  interactive: false,
  marked: [] as readonly string[],
  arrows: [] as readonly { from: string; to: string; brush: string }[],
  onMove: null as null | ((from: string, to: string) => void),
}));
vi.mock("@/features/board/Board", () => ({
  Board: (p: {
    fen: string;
    lastMove?: readonly string[];
    check: string | false;
    interactive: boolean;
    marked?: readonly string[];
    arrows?: readonly { from: string; to: string; brush: string }[];
    onMove(from: string, to: string): void;
  }) => {
    Object.assign(board, {
      fen: p.fen,
      lastMove: p.lastMove,
      check: p.check,
      interactive: p.interactive,
      marked: p.marked ?? [],
      arrows: p.arrows ?? [],
      onMove: p.onMove,
    });
    return <div data-testid="board" />;
  },
}));

/** The player as the pages put it together: board, feedback, moves once over, Hint and Show solution. */
function Player({ puzzle, opening }: { puzzle: Puzzle; opening?: PuzzleOpening }) {
  const play = usePuzzlePlay();
  const { start, session } = play;
  useEffect(() => start(puzzle, opening), [start, puzzle, opening]);
  return (
    <>
      <PuzzleBoard play={play} />
      <PuzzleFeedback play={play} />
      {play.finished && session && <PuzzleSteps game={session.game} ply={play.ply} onPly={play.showPly} />}
      {!play.finished && (
        <>
          <button type="button" disabled={!play.yourTurn || play.hintStep === 2} onClick={play.showHint}>
            {hintButtonLabel(play.hintStep)}
          </button>
          <button type="button" onClick={play.revealSolution}>
            Show solution
          </button>
        </>
      )}
      <output
        data-testid="result"
        data-status={session?.status}
        data-first-try={session ? String(solvedAtFirstTry(session)) : undefined}
      />
    </>
  );
}

/** The pieces of the board shown (the first part of its FEN). */
const placement = () => board.fen.split(" ")[0];
const move = (uci: string) => act(() => board.onMove?.(uci.slice(0, 2), uci.slice(2, 4)));
const feedback = () => screen.getByTestId("puzzle-feedback");
/** The moves listed, and the one the board shows. */
const listed = () => within(screen.getByRole("list", { name: "Moves" }));
const current = () =>
  listed()
    .queryAllByRole("button")
    .find((b) => b.hasAttribute("data-current"));
const button = (name: string) => screen.getByRole("button", { name });
/** The opponent's reply, played after a short pause. */
const reply = () => act(() => vi.advanceTimersByTimeAsync(REPLY_DELAY_MS + 50));

// Lichess 00008, by hand from its moves: 24…Bxg3 25.Rxe7 Qb1+ 26.Nc1 Qxc1+ 27.Qxc1.
const START = "r6k/pp2r2p/4Rp1Q/3p4/8/1N1P2R1/PqP2bPP/7K";
const AFTER = {
  Bxg3: "r6k/pp2r2p/4Rp1Q/3p4/8/1N1P2b1/PqP3PP/7K",
  Rxe7: "r6k/pp2R2p/5p1Q/3p4/8/1N1P2b1/PqP3PP/7K",
  Qb1: "r6k/pp2R2p/5p1Q/3p4/8/1N1P2b1/P1P3PP/1q5K",
  Nc1: "r6k/pp2R2p/5p1Q/3p4/8/3P2b1/P1P3PP/1qN4K",
  Qxc1: "r6k/pp2R2p/5p1Q/3p4/8/3P2b1/P1P3PP/2q4K",
  Qxc1end: "r6k/pp2R2p/5p2/3p4/8/3P2b1/P1P3PP/2Q4K",
};

describe("Show solution: the board stays where the solution starts", () => {
  it("then steps forward and back through it: buttons, arrow keys, Home and End, a click on a move", async () => {
    const user = userEvent.setup();
    renderWithMantine(<Player puzzle={LICHESS_00008} />);
    expect(placement()).toBe(AFTER.Bxg3);
    await user.click(button("Show solution"));
    expect(feedback()).toHaveTextContent("Here is the solution.");
    expect(screen.getByTestId("result")).toHaveAttribute("data-status", "failed"); // not solved
    // Still the position to solve, read-only; the whole line is listed.
    expect(placement()).toBe(AFTER.Bxg3);
    expect(board.interactive).toBe(false);
    expect(board.lastMove).toEqual(["f2", "g3"]);
    expect(
      listed()
        .getAllByRole("listitem")
        .map((r) => r.textContent),
    ).toEqual(["24.…Bxg3", "25.Rxe7Qb1+", "26.Nc1Qxc1+", "27.Qxc1…"]);
    expect(current()).toHaveTextContent("Bxg3");
    // While over, the opponent's move in large type gives way to the list.
    expect(screen.queryByTestId("puzzle-last-move")).toBeNull();

    await user.click(button("Forward"));
    expect(placement()).toBe(AFTER.Rxe7);
    expect(board.lastMove).toEqual(["e6", "e7"]);
    expect(current()).toHaveTextContent("Rxe7");
    await user.keyboard("{ArrowRight}");
    expect(placement()).toBe(AFTER.Qb1);
    expect(board.check).toBe("white"); // 25…Qb1+ checks the king on h1
    await user.keyboard("{ArrowLeft}");
    expect(placement()).toBe(AFTER.Rxe7);
    expect(board.check).toBe(false);
    await user.click(button("Back"));
    expect(placement()).toBe(AFTER.Bxg3);
    await user.click(listed().getByRole("button", { name: "Qxc1+" }));
    expect(placement()).toBe(AFTER.Qxc1);
    expect(current()).toHaveTextContent("Qxc1+");
    await user.click(button("Last move"));
    expect(placement()).toBe(AFTER.Qxc1end);
    expect(button("Forward")).toBeDisabled();
    expect(button("Last move")).toBeDisabled();
    await user.keyboard("{ArrowRight}"); // nothing after the last move
    expect(placement()).toBe(AFTER.Qxc1end);
    await user.keyboard("{Home}");
    expect(placement()).toBe(START); // before the opponent's first move
    expect(board.lastMove).toBeUndefined();
    expect(current()).toBeUndefined();
    expect(button("First move")).toBeDisabled();
    await user.keyboard("{End}");
    expect(placement()).toBe(AFTER.Qxc1end);
    await user.click(button("First move"));
    expect(placement()).toBe(START);
    expect(board.interactive).toBe(false);
  });

  it("asked for halfway, it starts at the move still to find", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithMantine(<Player puzzle={LICHESS_00008} />);
    move("e6e7");
    await reply(); // 25…Qb1+
    expect(placement()).toBe(AFTER.Qb1);
    await user.click(button("Show solution"));
    expect(placement()).toBe(AFTER.Qb1);
    expect(current()).toHaveTextContent("Qb1+");
    await user.keyboard("{ArrowRight}");
    expect(placement()).toBe(AFTER.Nc1);
  });

  it("asked for while the reply is coming, it starts after your move: the reply is the first step", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithMantine(<Player puzzle={LICHESS_00008} />);
    move("e6e7");
    expect(feedback()).toHaveTextContent("Correct! Keep going.");
    await user.click(button("Show solution"));
    await reply(); // the reply waiting is called off: the board does not move by itself
    expect(placement()).toBe(AFTER.Rxe7);
    await user.click(button("Forward"));
    expect(placement()).toBe(AFTER.Qb1);
  });

  it("a puzzle you made starts at its first position, nothing played", async () => {
    const user = userEvent.setup();
    const made: Puzzle = {
      id: "made",
      fen: BACK_RANK_FEN,
      moves: ["d8d1", "e3e1", "d1e1"],
      rating: 0,
      themes: [],
    };
    renderWithMantine(<Player puzzle={made} opening="yours" />);
    await user.click(button("Show solution"));
    expect(placement()).toBe("3r2k1/5ppp/8/8/8/4R3/5PPP/6K1");
    expect(current()).toBeUndefined();
    expect(button("Back")).toBeDisabled();
    await user.keyboard("{ArrowRight}");
    // 30…Rd1+ 31.Re1 Rxe1#.
    expect(placement()).toBe("6k1/5ppp/8/8/8/4R3/5PPP/3r2K1");
    expect(board.check).toBe("white");
    await user.keyboard("{ArrowRight}");
    expect(placement()).toBe("6k1/5ppp/8/8/8/8/5PPP/3rR1K1");
    await user.keyboard("{ArrowRight}");
    expect(placement()).toBe("6k1/5ppp/8/8/8/8/5PPP/4r1K1");
    expect(board.check).toBe("white"); // mate
  });

  it("plays no sound when shown, then each step forward plays its move's sound; a step back is silent", async () => {
    const played: string[] = [];
    setAudioBackend({ play: async (sound) => void played.push(sound.kind) });
    const user = userEvent.setup();
    renderWithMantine(<Player puzzle={LICHESS_00008} />);
    expect(played).toEqual(["capture"]); // the opponent's first move, 24…Bxg3
    played.length = 0;
    await user.click(button("Show solution"));
    expect(played).toEqual([]);
    await user.keyboard("{ArrowRight}"); // 25.Rxe7: a capture
    await user.keyboard("{ArrowRight}"); // 25…Qb1+: a check
    await user.keyboard("{ArrowLeft}");
    await vi.waitFor(() => expect(played).toEqual(["capture", "check"]));
  });
});

describe("solved: the moves stay to go back through", () => {
  it("the board at the mate, then a step back shows the position before it", async () => {
    const user = userEvent.setup();
    renderWithMantine(<Player puzzle={TWO_MATES} />);
    expect(screen.queryByTestId("puzzle-steps")).toBeNull();
    move("b1b8"); // Rb8#
    expect(feedback()).toHaveTextContent("Solved!");
    // By hand: 1…a6 2.Rb8#, the black king on g8 in check with no square to go to.
    expect(placement()).toBe("1R4k1/5ppp/p7/8/8/8/5PPP/2R3K1");
    expect(board.check).toBe("black");
    expect(current()).toHaveTextContent("Rb8#");
    await user.click(button("Back"));
    expect(placement()).toBe("6k1/5ppp/p7/8/8/8/5PPP/1RR3K1");
    expect(current()).toHaveTextContent("a6");
    await user.keyboard("{ArrowLeft}");
    expect(placement()).toBe("6k1/p4ppp/8/8/8/8/5PPP/1RR3K1");
    await user.keyboard("{End}");
    expect(placement()).toBe("1R4k1/5ppp/p7/8/8/8/5PPP/2R3K1");
  });

  it("while a puzzle is being played there is no move list, and the arrow keys move nothing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithMantine(<Player puzzle={LICHESS_00008} />);
    await user.keyboard("{ArrowLeft}{Home}{ArrowRight}{End}");
    expect(placement()).toBe(AFTER.Bxg3);
    expect(screen.queryByRole("list", { name: "Moves" })).toBeNull();
    expect(board.interactive).toBe(true);
    move("e6e7");
    await reply();
    await user.keyboard("{ArrowRight}{End}"); // no peeking at what comes next
    expect(placement()).toBe(AFTER.Qb1);
    expect(screen.queryByTestId("puzzle-steps")).toBeNull();
  });
});

describe("the hint: the piece, then the move, on every move to find", () => {
  it("marks the piece, then draws the move; after the reply it starts again for the next move", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderWithMantine(<Player puzzle={LICHESS_00008} />);
    // The opponent's last move as a yellow arrow, and no hint yet.
    expect(board.marked).toEqual([]);
    expect(board.arrows).toEqual([{ from: "f2", to: "g3", brush: "lastMove" }]);
    expect(screen.queryByTestId("puzzle-hint")).toBeNull();

    await user.click(button("Hint"));
    expect(board.marked).toEqual(["e6"]);
    expect(board.arrows).toEqual([{ from: "f2", to: "g3", brush: "lastMove" }]);
    expect(screen.getByTestId("puzzle-hint")).toHaveTextContent("Hint: move your rook");
    await user.click(button("Show where"));
    expect(board.marked).toEqual(["e6"]);
    expect(board.arrows).toEqual([
      { from: "f2", to: "g3", brush: "lastMove" },
      { from: "e6", to: "e7", brush: "green" },
    ]);
    expect(screen.getByTestId("puzzle-hint")).toHaveTextContent("Hint: Rxe7");
    // Both steps used: the button stays (nothing jumps under the pointer), but does nothing more.
    expect(button("Show where")).toBeDisabled();

    move("e6e7");
    expect(board.marked).toEqual([]);
    expect(screen.queryByTestId("puzzle-hint")).toBeNull();
    expect(button("Hint")).toBeDisabled(); // the reply is coming
    await reply(); // 25…Qb1+
    // The next move to find: the hint starts again from its first step.
    expect(button("Hint")).toBeEnabled();
    await user.click(button("Hint"));
    expect(board.marked).toEqual(["b3"]);
    expect(screen.getByTestId("puzzle-hint")).toHaveTextContent("Hint: move your knight");
    await user.click(button("Show where"));
    expect(board.arrows).toContainEqual({ from: "b3", to: "c1", brush: "green" });
    expect(screen.getByTestId("puzzle-hint")).toHaveTextContent("Hint: Nc1");
    move("b3c1");
    await reply(); // 26…Qxc1+
    await user.click(button("Hint"));
    expect(board.marked).toEqual(["h6"]);
    expect(screen.getByTestId("puzzle-hint")).toHaveTextContent("Hint: move your queen");
    move("h6c1"); // 27.Qxc1
    expect(feedback()).toHaveTextContent("Solved!");
    // Solved with the hint: solved (lichess counts it), but not at the first try.
    expect(screen.getByTestId("result")).toHaveAttribute("data-status", "solved");
    expect(screen.getByTestId("result")).toHaveAttribute("data-first-try", "false");
    // Once over, no hint is left on the board.
    expect(board.marked).toEqual([]);
    expect(board.arrows).toEqual([]);
  });

  it("a wrong move takes the hint away; it can be asked for again", async () => {
    const user = userEvent.setup();
    renderWithMantine(<Player puzzle={LICHESS_00008} />);
    await user.click(button("Hint"));
    await user.click(button("Show where"));
    move("h6h7"); // 25.Qxh7+?: not the move
    expect(feedback()).toHaveTextContent("That's not the move. Try again.");
    expect(board.marked).toEqual([]);
    expect(board.arrows).toEqual([{ from: "f2", to: "g3", brush: "lastMove" }]);
    await user.click(button("Hint"));
    expect(board.marked).toEqual(["e6"]);
  });

  it("not used, a solved puzzle counts at the first try", () => {
    renderWithMantine(<Player puzzle={TWO_MATES} />);
    move("b1b8");
    expect(screen.getByTestId("result")).toHaveAttribute("data-first-try", "true");
  });

  it("Show solution takes the hint away", async () => {
    const user = userEvent.setup();
    renderWithMantine(<Player puzzle={LICHESS_00008} />);
    await user.click(button("Hint"));
    await user.click(button("Show solution"));
    expect(board.marked).toEqual([]);
    expect(screen.queryByTestId("puzzle-hint")).toBeNull();
  });
});
