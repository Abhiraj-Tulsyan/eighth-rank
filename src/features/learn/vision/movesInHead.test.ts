/**
 * Moves in your head: the moves in words, and every question's right answer
 * in known positions. Each expected value below was worked out by hand from
 * the rules of chess (FIDE Laws, Articles 3.1–3.8 for how pieces move and
 * attack, 3.9 for check) and is explained next to it; the random questions
 * are checked again with chessops' attack tables and move generator, not the
 * drill's own helpers.
 */
import { attacks } from "chessops/attacks";
import { Chess } from "chessops/chess";
import { INITIAL_FEN, parseFen } from "chessops/fen";
import { makeSquare, parseSquare } from "chessops/util";
import { beforeAll, describe, expect, it } from "vitest";
import type { SquareName } from "@/features/game/game";
import { loadOpenings, type Opening } from "../openings";
import {
  attackersOf,
  finalPosition,
  GONE,
  judgeMoves,
  type Line,
  legalSquares,
  lineFromSans,
  lineText,
  MOVES_KINDS,
  type MovesQuestion,
  makeMovesQuestion,
  movesAnswer,
  movesBoard,
  NO,
  openingSans,
  pickLine,
  questionWords,
  touchedSquares,
  YES,
} from "./movesInHead";
import { pieceOf } from "./positionMemory";
import { Rng } from "./random";

const RUY = ["e4", "e5", "Nf3", "Nc6", "Bb5"];
const ruy = lineFromSans(RUY);

const choices = (...values: string[]) => values.map((value) => ({ value, label: value }));

function piece(line: Line, target: SquareName, values: string[]): MovesQuestion {
  return { kind: "piece", line, target, code: "x", choices: choices(...values) };
}

function attacked(line: Line, target: SquareName, p: string, by: "white" | "black"): MovesQuestion {
  return {
    kind: "attacked",
    line,
    target,
    piece: p as never,
    by,
    code: "x",
    choices: choices(YES, NO, GONE),
  };
}

function moves(line: Line, target: SquareName, p: string, values: string[]): MovesQuestion {
  return { kind: "moves", line, target, piece: p as never, code: "x", choices: choices(...values) };
}

describe("the moves", () => {
  it("are shown in notation and in words: 1. e4 e5 2. Nf3 Nc6 3. Bb5 (the Ruy Lopez)", () => {
    expect(lineText(ruy)).toBe("1. e4 e5 2. Nf3 Nc6 3. Bb5");
    expect(ruy.moves.map((m) => m.words)).toEqual([
      "pawn to e4",
      "pawn to e5",
      "knight to f3",
      "knight to c6",
      "bishop to b5",
    ]);
    expect(ruy.moves.map((m) => [m.ply, m.color, m.from, m.to])).toEqual([
      [1, "white", "e2", "e4"],
      [2, "black", "e7", "e5"],
      [3, "white", "g1", "f3"],
      [4, "black", "b8", "c6"],
      [5, "white", "f1", "b5"],
    ]);
    expect(ruy.fens[0]).toBe(INITIAL_FEN);
    // The Ruy Lopez position as published (three moves without a pawn move or capture).
    expect(ruy.fens.at(-1)).toBe("r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3");
  });

  it("say captures, check, checkmate, castling both ways, en passant and promotion", () => {
    const words = (sans: string[]) => lineFromSans(sans).moves.map((m) => m.words);
    expect(words(["e4", "d5", "exd5"]).at(-1)).toBe("pawn takes d5");
    expect(words(["e4", "e5", "Bc4", "Nc6", "Bxf7+"]).at(-1)).toBe("bishop takes f7, check");
    // Scholar's mate: the queen takes on f7, protected by the bishop on c4; the king cannot take it.
    expect(words(["e4", "e5", "Qh5", "Nc6", "Bc4", "Nf6", "Qxf7#"]).at(-1)).toBe("queen takes f7, checkmate");
    // En passant (FIDE 3.7.3.1): the pawn on e5 takes the pawn that just passed it, landing on d6.
    expect(words(["e4", "Nf6", "e5", "d5", "exd6"]).at(-1)).toBe("pawn takes d6");
    expect(words(["e4", "d5", "exd5", "c6", "dxc6", "Qb6", "cxb7", "Nf6", "bxa8=Q"]).at(-1)).toBe(
      "pawn takes a8, becomes a queen",
    );
    const short = lineFromSans(["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "O-O"]);
    expect(short.moves.at(-1)).toMatchObject({ san: "O-O", words: "castles short", from: "e1", to: "g1" });
    const long = lineFromSans(["d4", "d5", "Nc3", "Nc6", "Bf4", "Bf5", "Qd2", "Qd7", "O-O-O"]);
    expect(long.moves.at(-1)).toMatchObject({ san: "O-O-O", words: "castles long", from: "e1", to: "c1" });
  });

  it("refuse a move that is not legal", () => {
    expect(() => lineFromSans(["e5"])).toThrow(/not a legal move/);
  });

  it("come from an opening's movetext", () => {
    expect(openingSans({ pgn: "1. e4 e5 2. Nf3 Nc6 3. Bb5" })).toEqual(RUY);
  });

  it("are picked from the list given: each list's moves are remembered apart", () => {
    const list = (pgn: string): Opening[] => [
      { id: 0, eco: "C50", name: "Test", family: "Test", variation: "", pgn },
    ];
    const ruyOnly = list("1. e4 e5 2. Nf3 Nc6 3. Bb5");
    const italianOnly = list("1. e4 e5 2. Nf3 Nc6 3. Bc4");
    expect(lineText(pickLine(new Rng(1), ruyOnly, 5))).toBe("1. e4 e5 2. Nf3 Nc6 3. Bb5");
    expect(lineText(pickLine(new Rng(1), italianOnly, 5))).toBe("1. e4 e5 2. Nf3 Nc6 3. Bc4");
    expect(lineText(pickLine(new Rng(1), ruyOnly, 3))).toBe("1. e4 e5 2. Nf3");
    // Only openings with enough moves: the two-move one is never picked for three.
    const mixed = [...list("1. d4 d5"), ...ruyOnly];
    for (let seed = 1; seed <= 20; seed++) {
      expect(lineText(pickLine(new Rng(seed), mixed, 3))).toBe("1. e4 e5 2. Nf3");
    }
  });

  it("mark the squares whose piece changed", () => {
    // e2 and e4, e7 and e5, g1 and f3, b8 and c6, f1 and b5.
    expect(touchedSquares(ruy).sort()).toEqual(["b5", "b8", "c6", "e2", "e4", "e5", "e7", "f1", "f3", "g1"]);
  });
});

describe("which piece is on a square now (after 1. e4 e5 2. Nf3 Nc6 3. Bb5)", () => {
  it("b5: White's bishop, which came from f1", () => {
    const q = piece(ruy, "b5", ["white-bishop", "empty", "black-bishop"]);
    expect(questionWords(q)).toBe("Which piece is on b5 now?");
    expect(movesAnswer(q)).toBe("white-bishop");
    expect(judgeMoves(q, "white-bishop")).toEqual({
      correct: true,
      given: "white-bishop",
      answer: "white-bishop",
      sentence: "",
    });
    expect(judgeMoves(q, "empty")).toMatchObject({
      correct: false,
      sentence: "White's bishop came to b5 with 3. Bb5.",
    });
  });

  it("c6: Black's knight; e2 and g1: empty, the pawn and the knight have left", () => {
    expect(movesAnswer(piece(ruy, "c6", ["black-knight", "empty", "white-knight"]))).toBe("black-knight");
    expect(judgeMoves(piece(ruy, "c6", ["black-knight", "empty", "x"]), "empty").sentence).toBe(
      "Black's knight came to c6 with 2... Nc6.",
    );
    expect(judgeMoves(piece(ruy, "e2", ["white-pawn", "empty", "x"]), "white-pawn")).toMatchObject({
      correct: false,
      answer: "empty",
      sentence: "e2 is empty: White's pawn left it with 1. e4.",
    });
    expect(judgeMoves(piece(ruy, "g1", ["white-knight", "empty", "x"]), "white-knight").sentence).toBe(
      "g1 is empty: White's knight left it with 2. Nf3.",
    );
  });

  it("a capture says what was taken; en passant empties a square no move went to", () => {
    const takes = lineFromSans(["e4", "d5", "exd5"]);
    expect(judgeMoves(piece(takes, "d5", ["white-pawn", "black-pawn", "empty"]), "black-pawn")).toMatchObject(
      {
        answer: "white-pawn",
        sentence: "White's pawn came to d5 with 2. exd5, taking Black's pawn.",
      },
    );
    const passant = lineFromSans(["e4", "Nf6", "e5", "d5", "exd6"]);
    expect(judgeMoves(piece(passant, "d5", ["black-pawn", "empty", "x"]), "black-pawn")).toMatchObject({
      answer: "empty",
      sentence: "d5 is empty: Black's pawn there was taken en passant with 3. exd6.",
    });
    expect(movesAnswer(piece(passant, "d6", ["white-pawn", "empty", "x"]))).toBe("white-pawn");
    // Castling moves the rook too: it came to f1 and left h1.
    const castled = lineFromSans(["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "O-O"]);
    expect(judgeMoves(piece(castled, "f1", ["white-rook", "empty", "x"]), "empty").sentence).toBe(
      "White's rook came to f1 with 4. O-O.",
    );
    expect(judgeMoves(piece(castled, "h1", ["white-rook", "empty", "x"]), "white-rook").sentence).toBe(
      "h1 is empty: White's rook left it with 4. O-O.",
    );
  });
});

describe("is a piece attacked (after 1. e4 e5 2. Nf3 Nc6 3. Bb5)", () => {
  const pos = finalPosition(ruy);

  it("Black's knight on c6 is attacked by White: the bishop on b5, one step along its diagonal", () => {
    const q = attacked(ruy, "c6", "n", "white");
    expect(questionWords(q)).toBe("Is Black's knight on c6 attacked by White?");
    expect(attackersOf(pos, "c6", "white")).toEqual(["b5"]);
    expect(movesAnswer(q)).toBe(YES);
    expect(judgeMoves(q, NO)).toMatchObject({
      correct: false,
      answer: YES,
      sentence: "c6 is attacked by White's bishop on b5.",
    });
  });

  it("Black's pawn on e5 is attacked by the knight on f3", () => {
    expect(attackersOf(pos, "e5", "white")).toEqual(["f3"]);
    expect(movesAnswer(attacked(ruy, "e5", "p", "white"))).toBe(YES);
  });

  it("White's pawn on e4 is not attacked: no black piece reaches it", () => {
    // Nc6 reaches a5, b4, d4, e7, b8, d8, a7, e5; Qd8 and Bf8 have open diagonals that miss e4.
    const q = attacked(ruy, "e4", "P", "black");
    expect(movesAnswer(q)).toBe(NO);
    expect(judgeMoves(q, YES).sentence).toBe("No black piece attacks e4.");
  });

  it("White's knight on g1 is not there any more: it went to f3", () => {
    const q = attacked(ruy, "g1", "N", "black");
    expect(movesAnswer(q)).toBe(GONE);
    expect(judgeMoves(q, NO).sentence).toBe("White's knight is no longer on g1: it left with 2. Nf3.");
  });

  it("a piece that was taken is not there any more; a queen in the knight's reach is attacked", () => {
    const takes = lineFromSans(["e4", "d5", "exd5"]);
    expect(judgeMoves(attacked(takes, "d5", "p", "white"), YES)).toMatchObject({
      answer: GONE,
      sentence: "Black's pawn is no longer on d5: it was taken with 2. exd5.",
    });
    const scandi = lineFromSans(["e4", "d5", "exd5", "Qxd5", "Nc3"]);
    // c3 → d5 is a knight's move (one file, two ranks); the queen on d1 is blocked by the pawn on d2.
    expect(attackersOf(finalPosition(scandi), "d5", "white")).toEqual(["c3"]);
    expect(movesAnswer(attacked(scandi, "d5", "q", "white"))).toBe(YES);
  });

  it("a pawn that may be taken en passant is never asked about (its square is not attacked)", () => {
    // After 2... d5 the pawn on e5 may take d5 en passant, though it attacks only d6 and f6.
    const line = lineFromSans(["e4", "Nf6", "e5", "d5"]);
    expect(attackersOf(finalPosition(line), "d5", "white")).toEqual([]);
    for (let seed = 1; seed <= 200; seed++) {
      const q = makeMovesQuestion(new Rng(seed), line, ["attacked"]);
      if (q.kind === "attacked" && q.by === "white") expect(q.target).not.toBe("d5");
    }
  });
});

describe("where can a piece go", () => {
  const pos = finalPosition(ruy);

  it("the knight on f3 (after 3. Bb5, as if it were White's move): d4, e5 (taking), g1, g5 and h4", () => {
    // From f3 a knight reaches d2, d4, e1, e5, g1, g5, h2, h4; d2 and h2 hold White's pawns and e1 its king.
    expect(legalSquares(pos, "f3")).toEqual(["d4", "e5", "g1", "g5", "h4"]);
    const q = moves(ruy, "f3", "N", ["g5", "d2", "e3"]);
    expect(questionWords(q)).toBe("Where could White's knight on f3 go if it were White's move?");
    expect(movesAnswer(q)).toBe("g5");
    expect(judgeMoves(q, "d2").sentence).toBe(
      "White's own pawn is on d2; the knight can go to d4, e5, g1, g5 and h4.",
    );
    expect(judgeMoves(q, "e3").sentence).toBe(
      "A knight on f3 cannot reach e3 in one move; the knight can go to d4, e5, g1, g5 and h4.",
    );
  });

  it("the bishop on b5: up to c6 (taking the knight, which blocks d7), and back to f1", () => {
    expect(legalSquares(pos, "b5")).toEqual(["a4", "a6", "c4", "c6", "d3", "e2", "f1"]);
    const q = moves(ruy, "b5", "B", ["d7", "f1", "b6"]);
    expect(judgeMoves(q, "d7").sentence).toBe(
      "Black's knight on c6 is in the way; the bishop can go to a4, a6, c4, c6, d3, e2 and f1.",
    );
  });

  it("Black's knight on c6, Black to move: a5, b4, b8, d4 and e7", () => {
    // a7 and e5 hold Black's pawns, d8 its queen; d7 still shields the king from the bishop, so no pin.
    expect(legalSquares(pos, "c6")).toEqual(["a5", "b4", "b8", "d4", "e7"]);
    expect(questionWords(moves(ruy, "c6", "n", ["d4", "a7", "c5"]))).toBe(
      "Where can Black's knight on c6 go?",
    );
  });

  it("in check, only moves that answer it: after 1. d4 e6 2. c4 Bb4+, the queen can only block on d2", () => {
    const check = lineFromSans(["d4", "e6", "c4", "Bb4+"]);
    const inCheck = finalPosition(check);
    expect(legalSquares(inCheck, "d1")).toEqual(["d2"]);
    expect(legalSquares(inCheck, "b1")).toEqual(["c3", "d2"]);
    // Black cannot "pass" while White is in check, so Black's pieces are not asked about.
    expect(legalSquares(inCheck, "b4")).toBeNull();
    expect(legalSquares(inCheck, "e4")).toBeNull(); // an empty square
    const q = moves(check, "d1", "Q", ["d3", "d2", "c2"]);
    expect(movesAnswer(q)).toBe("d2");
    expect(judgeMoves(q, "d3").sentence).toBe(
      "Moving to d3 would leave White's king in check; the queen can go to d2.",
    );
  });
});

describe("the board after the answer", () => {
  it("shows the position, the last move and what the question was about", () => {
    const right = movesBoard(piece(ruy, "b5", ["white-bishop", "empty", "x"]), "white-bishop");
    expect(right.fen).toBe("r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R");
    expect(right.lastMove).toEqual(["f1", "b5"]);
    expect(right.marks.map((m) => m.square)).toEqual(["b5"]);
    expect(right.marks[0]?.svg).toContain('data-mark="right"');
    expect(right.arrows).toEqual([]); // the last move brought it: already highlighted

    const knight = movesBoard(piece(ruy, "f3", ["white-knight", "empty", "x"]), "empty");
    expect(knight.marks[0]?.svg).toContain('data-mark="target"');
    expect(knight.arrows).toEqual([{ from: "g1", to: "f3", brush: "green" }]);

    const attackedView = movesBoard(attacked(ruy, "c6", "n", "white"), YES);
    expect(attackedView.arrows).toEqual([{ from: "b5", to: "c6", brush: "red" }]);
    expect(movesBoard(attacked(ruy, "g1", "N", "black"), GONE).arrows).toEqual([]);

    const where = movesBoard(moves(ruy, "f3", "N", ["g5", "d2", "e3"]), "e3");
    const kinds = Object.fromEntries(
      where.marks.map((m) => [m.square, m.svg.match(/data-mark="(\w+)"/)?.[1]]),
    );
    expect(kinds).toEqual({
      f3: "target",
      d4: "line",
      e5: "line",
      g1: "line",
      g5: "right",
      h4: "line",
      e3: "wrong",
    });
  });
});

/** The squares `by` attacks, from chessops' attack tables (FIDE 3.2–3.8), piece by piece. */
function attackedBy(pos: Chess, by: "white" | "black"): Set<string> {
  const out = new Set<string>();
  for (const [sq, p] of pos.board) {
    if (p.color !== by) continue;
    for (const t of attacks(p, sq, pos.board.occupied)) out.add(makeSquare(t));
  }
  return out;
}

describe("questions from the openings list", () => {
  let openings: Opening[];
  beforeAll(async () => {
    openings = await loadOpenings();
  });

  it("are a real opening's first moves, as many as the level, with one right answer each", () => {
    const asked = { piece: 0, attacked: 0, moves: 0 };
    const text = (sans: readonly string[]) => sans.map((s) => s.replace(/[+#]$/, "")).join(" ");
    // The first moves of every opening in the list, at every length, worked out once: a line is
    // a real opening's first `level` moves exactly when it is among them (it has `level` moves).
    const starts = new Set(
      openings.flatMap((o) => {
        const sans = openingSans(o);
        return sans.map((_, i) => text(sans.slice(0, i + 1)));
      }),
    );
    for (let level = 2; level <= 10; level++) {
      for (let seed = 1; seed <= 25; seed++) {
        const rng = new Rng(level * 1000 + seed);
        const line = pickLine(rng, openings, level);
        expect(line.moves).toHaveLength(level);
        expect(starts.has(text(line.moves.map((m) => m.san))), lineText(line)).toBe(true);
        for (const kind of MOVES_KINDS) {
          // That kind first; when the position has none of it (only the king can move), the next.
          const q = makeMovesQuestion(rng, line, [kind, ...MOVES_KINDS]);
          asked[q.kind] += 1;
          const values = q.choices.map((c) => c.value);
          expect(new Set(values).size, lineText(line)).toBe(3);
          const answer = movesAnswer(q);
          expect(
            values.filter((v) => v === answer),
            `${lineText(line)}: ${questionWords(q)}`,
          ).toHaveLength(1);
          // The answer again, from the final FEN with chessops alone.
          const setup = parseFen(line.fens.at(-1) as string).unwrap();
          const pos = Chess.fromSetup(setup).unwrap();
          const here = pos.board.get(parseSquare(q.target));
          if (q.kind === "piece") {
            expect(answer).toBe(here ? `${here.color}-${here.role}` : "empty");
          } else if (q.kind === "attacked") {
            const { color, role } = pieceOf(q.piece);
            expect(color).not.toBe(q.by);
            expect(role).not.toBe("king");
            const there = here?.color === color && here.role === role;
            expect(answer).toBe(!there ? GONE : attackedBy(pos, q.by).has(q.target) ? YES : NO);
          } else {
            const { color, role } = pieceOf(q.piece);
            expect(["king", "pawn"]).not.toContain(role);
            expect(here).toEqual({ color, role, promoted: false });
            // Its legal moves with its side to move (no en passant square: that belongs to the other side).
            const turned = Chess.fromSetup({ ...setup, turn: color, epSquare: undefined });
            expect(turned.isOk, `${lineText(line)}: ${q.target}`).toBe(true);
            const legal = [...turned.unwrap().dests(parseSquare(q.target))].map(makeSquare);
            expect(values.filter((v) => legal.includes(v as SquareName))).toEqual([answer]);
          }
        }
      }
    }
    // Each kind is asked about as often, but for the few positions that do not allow it.
    expect(asked.piece).toBeGreaterThanOrEqual(225); // always possible: every move changes a square
    expect(asked.attacked).toBeGreaterThan(215);
    expect(asked.moves).toBeGreaterThan(215);
  });
});
