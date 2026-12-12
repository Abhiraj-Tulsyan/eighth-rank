/** Recording a puzzle's solution: moves by the rules (FIDE Laws), taken back, and when the line is a solution. */
import { chessgroundDests } from "chessops/compat";
import { makeBoardFen } from "chessops/fen";
import type { NormalMove } from "chessops/types";
import { parseUci } from "chessops/util";
import { describe, expect, it } from "vitest";
import { currentFen, positionFromFen } from "@/features/game/game";
import { BACK_RANK_FEN, SCHOLAR_FEN } from "@/test/madePuzzleFixtures";
import { addMove, MAX_SOLUTION_PLIES, solutionGame, solutionProblem, takeBack } from "./solution";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

describe("recording the solution", () => {
  it("adds legal moves for both sides, in turn, and refuses illegal ones", () => {
    let line = addMove(BACK_RANK_FEN, [], "d8d1");
    expect(line).toEqual(["d8d1"]);
    // White must answer the check (FIDE 3.9): only the rook can block on e1.
    expect(addMove(BACK_RANK_FEN, line ?? [], "g1f1")).toBeNull();
    line = addMove(BACK_RANK_FEN, line ?? [], "e3e1");
    expect(line).toEqual(["d8d1", "e3e1"]);
    line = addMove(BACK_RANK_FEN, line ?? [], "d1e1");
    expect(solutionGame(BACK_RANK_FEN, line ?? []).moves.map((m) => m.san)).toEqual(["Rd1+", "Re1", "Rxe1#"]);
    // After checkmate there is no move left (FIDE 5.1.1).
    expect(addMove(BACK_RANK_FEN, line ?? [], "g8f8")).toBeNull();
  });

  it("takes back the last move only", () => {
    expect(takeBack(["d8d1", "e3e1", "d1e1"])).toEqual(["d8d1", "e3e1"]);
    expect(takeBack([])).toEqual([]);
  });

  it("is a solution once it has a move and ends with the solver's move", () => {
    expect(solutionProblem(SCHOLAR_FEN, [])).toBe(
      "Play the solution on the board, starting with White's move.",
    );
    expect(solutionProblem(BACK_RANK_FEN, [])).toBe(
      "Play the solution on the board, starting with Black's move.",
    );
    expect(solutionProblem(SCHOLAR_FEN, ["h5f7"])).toBeNull();
    expect(solutionProblem(BACK_RANK_FEN, ["d8d1", "e3e1"])).toBe(
      "End the solution with Black's move: play Black's next move, or take back White's last one.",
    );
    expect(solutionProblem(BACK_RANK_FEN, ["d8d1", "e3e1", "d1e1"])).toBeNull();
  });

  it("holds at most 59 moves (30 of the solver's)", () => {
    // A long line without repeating a position: each move the first legal one leading somewhere new.
    // Each candidate is tried on a copy of the position first, so the line is replayed only for the
    // move kept (trying every move on the whole line took seconds under load).
    let line: string[] = [];
    const seen = new Set<string>();
    while (line.length < MAX_SOLUTION_PLIES) {
      const pos = positionFromFen(currentFen(solutionGame(START, line)));
      const leadsSomewhereNew = (uci: string) => {
        const after = pos.clone();
        after.play(parseUci(uci) as NormalMove);
        return !seen.has(makeBoardFen(after.board));
      };
      let next: string[] | null = null;
      for (const uci of [...chessgroundDests(pos)].flatMap(([from, tos]) =>
        tos.map((to) => `${from}${to}`),
      )) {
        next = leadsSomewhereNew(uci) ? addMove(START, line, uci) : null;
        if (next) break;
      }
      if (!next) throw new Error("no new position");
      seen.add(currentFen(solutionGame(START, next)).split(" ")[0] as string);
      line = next;
    }
    expect(line).toHaveLength(59);
    const pos = positionFromFen(currentFen(solutionGame(START, line)));
    const [from, tos] = [...chessgroundDests(pos)][0] ?? [];
    expect(addMove(START, line, `${from}${tos?.[0]}`)).toBeNull();
  });

  it("stops where the rules end the game: a fifth repetition (FIDE 9.6.1)", () => {
    const dance = ["g1f3", "g8f6", "f3g1", "f6g8"];
    let line: string[] = [];
    for (let i = 0; i < 16; i++) line = addMove(START, line, dance[i % 4] as string) ?? line;
    // The starting position stands for the fifth time: no move is added after it.
    expect(line).toHaveLength(16);
    expect(addMove(START, line, "g1f3")).toBeNull();
  });

  it("says which move of a stored line is not legal", () => {
    expect(() => solutionGame(SCHOLAR_FEN, ["h5h8"])).toThrow("h5h8 is not legal");
  });
});
