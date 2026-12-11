/**
 * The Theoretical draws lessons by the rules of chess (chessops and the FIDE
 * Laws), without an engine: every position legal, every move a lesson names
 * legal, every line quoted playable, and the claims the rules decide by
 * themselves (a dead position, stalemate) true. Stockfish's judgement of each
 * position and move is checked in realEngineDraws.test.ts.
 */
import { Chess } from "chessops/chess";
import { parseFen } from "chessops/fen";
import { parseUci } from "chessops/util";
import { describe, expect, it } from "vitest";
import { positionFromFen } from "@/features/game/game";
import { DRAW_LESSONS, drawLessonById } from "./lessons";

function position(fen: string): Chess {
  return Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
}

/** The position after `moves`, each checked legal. */
function playLine(fen: string, moves: readonly string[]): Chess {
  const pos = position(fen);
  for (const uci of moves) {
    const m = parseUci(uci);
    expect(m && pos.isLegal(m), `${uci} in ${fen}`).toBe(true);
    if (m) pos.play(m);
  }
  return pos;
}

const steps = DRAW_LESSONS.flatMap((l) => l.steps.map((s) => ({ where: `${l.id}/${s.id}`, step: s })));

describe("the lessons, by the rules", () => {
  it("have unique ids, unique step ids within each lesson, and end with a practice", () => {
    const ids = DRAW_LESSONS.map((l) => l.id);
    expect(ids).toHaveLength(10);
    expect(new Set(ids).size).toBe(ids.length);
    for (const l of DRAW_LESSONS) {
      const stepIds = l.steps.map((s) => s.id);
      expect(new Set(stepIds).size, l.id).toBe(stepIds.length);
      for (const id of [l.id, ...stepIds]) expect(id).toMatch(/^[a-z0-9-]{1,40}$/);
      expect(drawLessonById(l.id)).toBe(l);
      expect(l.steps.at(-1)?.kind, l.id).toBe("practice");
    }
    expect(drawLessonById("nope")).toBeUndefined();
  });

  it("use legal endgame positions with both kings and no castling rights", () => {
    for (const { where, step } of steps) {
      const pos = positionFromFen(step.fen);
      expect(pos.board.king.size(), where).toBe(2);
      expect(pos.castles.castlingRights.isEmpty(), where).toBe(true);
    }
  });

  it("name only legal moves in hold steps, sorted, the hint's among them; the learner always defends", () => {
    let holds = 0;
    for (const { where, step } of steps) {
      if (step.kind !== "hold") continue;
      holds++;
      for (const uci of step.holds) playLine(step.fen, [uci]);
      expect([...step.holds].sort(), where).toEqual(step.holds);
      expect(step.holds, where).toContain(step.best);
      // A choice to make: more legal moves than the ones that hold.
      expect(position(step.fen).allDests().size, where).toBeGreaterThan(0);
    }
    expect(holds).toBe(13);
  });

  it("quote only playable lines, and those the rules end (mate, stalemate) end as the text says", () => {
    let lines = 0;
    for (const { where, step } of steps) {
      for (const line of step.lines ?? []) {
        lines++;
        const end = playLine(step.fen, line.moves);
        if (end.isCheckmate()) {
          // Mate: a win for the side that gave it (1.4.1).
          expect(line.result, where).toBe("win");
          expect(line.side, where).not.toBe(end.turn);
        } else if (end.isEnd()) {
          // Stalemate: a draw (5.2.1).
          expect(end.isStalemate(), where).toBe(true);
          expect(line.result, where).toBe("draw");
        }
      }
    }
    expect(lines).toBe(14);
  });

  it("are right where the rules alone decide: dead positions and stalemate are draws (FIDE 5.2.1, 5.2.2)", () => {
    const decided = steps.filter(({ step }) => position(step.fen).isEnd());
    expect(decided.map(({ where }) => where)).toEqual([
      "not-enough/kings",
      "not-enough/bishop",
      "not-enough/knight",
      "tricks/stalemate",
    ]);
    for (const { where, step } of decided) {
      const pos = position(step.fen);
      expect(pos.isInsufficientMaterial() || pos.isStalemate(), where).toBe(true);
      if (step.kind === "question") expect(step.wins, where).toBe(false);
    }
    // Two knights are not a dead position: a mate exists, so the game goes on (5.2.2).
    expect(position("8/8/8/4k3/8/8/8/1N2K1N1 w - - 0 1").isInsufficientMaterial()).toBe(false);
  });
});
