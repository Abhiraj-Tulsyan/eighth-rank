/**
 * The puzzle editor's rules. Expected values come from the FIDE Laws of
 * Chess (the article is named with each case), never from what the code
 * happens to print.
 */
import { describe, expect, it } from "vitest";
import { positionFromFen } from "@/features/game/game";
import {
  castlingOptions,
  castlingPossible,
  cleared,
  clickWithPiece,
  type EditorSetup,
  EMPTY_SETUP,
  editorFen,
  epOptions,
  FenReadError,
  type Placement,
  problems,
  putPiece,
  readyFen,
  removePiece,
  setupFromFen,
  sideToPlay,
  startingSetup,
  withCastling,
  withEpSquare,
  withPlacement,
  withTurn,
} from "./editor";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/** A setup from a FEN (castling and en passant as written). */
const at = (fen: string): EditorSetup => setupFromFen(fen);
/** White to play with these pieces, castling left allowed. */
const pieces = (placement: Placement, turn: "white" | "black" = "white"): EditorSetup => ({
  ...EMPTY_SETUP,
  placement,
  turn,
});

describe("putting pieces on the board and taking them off", () => {
  it("puts a piece on a square, replacing whatever stood there, and takes it off", () => {
    let p: Placement = {};
    p = putPiece(p, "e4", "N");
    expect(p).toEqual({ e4: "N" });
    p = putPiece(p, "e4", "q");
    expect(p).toEqual({ e4: "q" });
    p = removePiece(p, "e4");
    expect(p).toEqual({});
    expect(removePiece({ a1: "R" }, "h8")).toEqual({ a1: "R" });
  });

  it("with a piece picked, a click puts it on the square, and a second click on it takes it off", () => {
    let p: Placement = { d4: "p" };
    p = clickWithPiece(p, "e4", "N");
    expect(p).toEqual({ d4: "p", e4: "N" });
    p = clickWithPiece(p, "d4", "N"); // another piece there: replaced
    expect(p).toEqual({ d4: "N", e4: "N" });
    p = clickWithPiece(p, "e4", "N"); // the same piece: off
    expect(p).toEqual({ d4: "N" });
  });

  it("clears the board but keeps the side to play", () => {
    const black = withTurn(startingSetup(), "black");
    expect(cleared(black)).toEqual({ ...EMPTY_SETUP, turn: "black" });
  });

  it("starts from the starting position, with every castling allowed", () => {
    expect(editorFen(startingSetup())).toBe(START);
  });
});

describe("reading a FEN", () => {
  it("keeps the pieces, the side to play, castling, en passant and the move counts", () => {
    const s = at("r3k2r/8/8/3pP3/8/8/8/R3K2R w Kq d6 0 23");
    expect(s.placement).toEqual({ a8: "r", e8: "k", h8: "r", d5: "p", e5: "P", a1: "R", e1: "K", h1: "R" });
    expect(s.turn).toBe("white");
    expect(s.castling).toEqual({ K: true, Q: false, k: false, q: true });
    expect(s.epSquare).toBe("d6");
    expect(s.fullmoves).toBe(23);
    expect(editorFen(s)).toBe("r3k2r/8/8/3pP3/8/8/8/R3K2R w Kq d6 0 23");
  });

  it("loads a position that is wrong, so the problems can say what to fix", () => {
    const s = at("4k3/8/8/8/8/8/8/8 w - - 0 1");
    expect(problems(s)).toEqual(["Put a white king on the board."]);
  });

  it("says in plain words why a text is not a FEN", () => {
    expect(() => setupFromFen("   ")).toThrow("Paste a FEN first.");
    expect(() => setupFromFen("hello")).toThrow(FenReadError);
    expect(() => setupFromFen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR x KQkq - 0 1")).toThrow(
      "That FEN cannot be read: the side to play must be w or b.",
    );
    expect(() => setupFromFen("rnbqkbnr/pppppppp/9/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1")).toThrow(
      "That FEN cannot be read: the pieces (its first part) cannot be read.",
    );
  });
});

describe("the side to play", () => {
  it("is written in the FEN, and a new side drops an en passant square that belonged to the other", () => {
    const s = at("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2");
    expect(editorFen(s)).toBe("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2");
    const black = withTurn(s, "black");
    expect(black.epSquare).toBeNull();
    expect(editorFen(black)).toBe("4k3/8/8/3pP3/8/8/8/4K3 b - - 0 2");
    expect(withTurn(s, "white")).toBe(s);
    expect(sideToPlay(editorFen(black))).toBe("Black to play");
  });
});

describe("castling (FIDE 3.8.2.1: the king and the rook have not moved)", () => {
  it("is offered only while the king and that rook stand on their first squares", () => {
    const all: Placement = { e1: "K", a1: "R", h1: "R", e8: "k", a8: "r", h8: "r" };
    expect(castlingOptions(all)).toEqual(["K", "Q", "k", "q"]);
    expect(castlingOptions({ ...removePiece(all, "h1"), g1: "R" })).toEqual(["Q", "k", "q"]);
    expect(castlingOptions(removePiece(all, "a8"))).toEqual(["K", "Q", "k"]);
    // The king off its square: neither of its castlings.
    expect(castlingOptions({ ...removePiece(all, "e1"), f1: "K" })).toEqual(["k", "q"]);
    // A rook of the other colour in the corner is not the king's rook.
    expect(castlingPossible({ e1: "K", h1: "r" }, "K")).toBe(false);
    expect(castlingPossible({ e1: "K", h1: "R" }, "K")).toBe(true);
  });

  it("is allowed by default (as in composed problems) and can be switched off; the FEN has only what applies", () => {
    const s = pieces({ e1: "K", h1: "R", e8: "k", a8: "r" });
    expect(editorFen(s)).toBe("r3k3/8/8/8/8/8/8/4K2R w Kq - 0 1");
    expect(editorFen(withCastling(s, "K", false))).toBe("r3k3/8/8/8/8/8/8/4K2R w q - 0 1");
    // Moving the rook away takes its castling away; back home, it is allowed again.
    const moved = withPlacement(s, { e1: "K", h2: "R", e8: "k", a8: "r" });
    expect(editorFen(moved)).toBe("r3k3/8/8/8/8/8/7R/4K3 w q - 0 1");
    expect(editorFen(withPlacement(moved, s.placement))).toBe("r3k3/8/8/8/8/8/8/4K2R w Kq - 0 1");
  });
});

describe("en passant (FIDE 3.7.3.1: only right after the two-square move, by a pawn beside it)", () => {
  it("is offered where the opponent's pawn may have just moved two squares and one of ours stands beside it", () => {
    // Black's pawn on d5 (d7 and d6 empty), White's pawn on e5.
    const s = pieces({ e1: "K", e8: "k", d5: "p", e5: "P" });
    expect(epOptions(s)).toEqual([{ square: "d6", from: "d7", to: "d5" }]);
    expect(editorFen(s)).toBe("4k3/8/8/3pP3/8/8/8/4K3 w - - 0 1");
    const chosen = withEpSquare(s, "d6");
    expect(editorFen(chosen)).toBe("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1");
    // And for Black: White's pawn on c4 just came from c2, Black's pawn on b4 takes it on c3.
    const black = pieces({ e1: "K", e8: "k", c4: "P", b4: "p" }, "black");
    expect(epOptions(black)).toEqual([{ square: "c3", from: "c2", to: "c4" }]);
  });

  it("is not offered when no pawn of ours stands beside it, when the squares it crossed are taken, or for a pawn of our own", () => {
    expect(epOptions(pieces({ e1: "K", e8: "k", d5: "p", f5: "P" }))).toEqual([]);
    expect(epOptions(pieces({ e1: "K", e8: "k", d5: "p", e5: "P", d6: "n" }))).toEqual([]);
    expect(epOptions(pieces({ e1: "K", e8: "k", d5: "p", e5: "P", d7: "b" }))).toEqual([]);
    expect(epOptions(pieces({ e1: "K", e8: "k", d5: "P", e5: "P" }))).toEqual([]);
    // White to play: a white pawn that "just moved" would be Black's capture, not White's.
    expect(epOptions(pieces({ e1: "K", e8: "k", d4: "P", e4: "p" }))).toEqual([]);
  });

  it("is not offered when the capture would leave the king in check (the pawn is pinned along the rank)", () => {
    // Taking exd6 would open the fifth rank between Black's rook on a5 and White's king on h5.
    const pinned = pieces({ h5: "K", a5: "r", d5: "p", e5: "P", e8: "k" });
    expect(epOptions(pinned)).toEqual([]);
  });

  it("is dropped when the pieces no longer allow it, and never written for a square that does not apply", () => {
    const s = withEpSquare(pieces({ e1: "K", e8: "k", d5: "p", e5: "P" }), "d6");
    expect(withPlacement(s, { e1: "K", e8: "k", d5: "p" }).epSquare).toBeNull();
    expect(editorFen(withEpSquare(pieces({ e1: "K", e8: "k" }), "d6"))).toBe("4k3/8/8/8/8/8/8/4K3 w - - 0 1");
  });

  it("resets the fifty-move count, since a pawn has just moved (FIDE 9.3)", () => {
    const s = withEpSquare({ ...pieces({ e1: "K", e8: "k", d5: "p", e5: "P" }), halfmoves: 12 }, "d6");
    expect(editorFen(s)).toBe("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1");
  });
});

describe("what is wrong with a position, in plain words", () => {
  const cases: [string, Placement, "white" | "black", string[]][] = [
    [
      "an empty board (FIDE 2.2: each side has a king)",
      {},
      "white",
      ["Put a white king on the board.", "Put a black king on the board."],
    ],
    [
      "two white kings",
      { e1: "K", d1: "K", e8: "k" },
      "white",
      ["White has 2 kings: each side has exactly one."],
    ],
    [
      "a pawn on the last rank (FIDE 3.7.5: it is promoted there)",
      { e1: "K", e8: "k", a8: "P" },
      "white",
      ["Pawns never stand on the first or the last rank: move the pawn on a8."],
    ],
    [
      "pawns on the first rank (they never move backwards, 3.7.1)",
      { e1: "K", e8: "k", a1: "p", h1: "P" },
      "white",
      ["Pawns never stand on the first or the last rank: move the pawns on a1 and h1."],
    ],
    [
      "nine pawns (a side starts with 8, 2.3)",
      {
        e1: "K",
        e8: "k",
        a2: "P",
        b2: "P",
        c2: "P",
        d2: "P",
        e2: "P",
        f2: "P",
        g2: "P",
        h2: "P",
        a3: "P",
      },
      "white",
      ["White has 9 pawns: a side has at most 8."],
    ],
    [
      "a third knight with all 8 pawns (an extra piece is a promoted pawn, 3.7.5.1)",
      {
        e1: "K",
        e8: "k",
        a2: "P",
        b2: "P",
        c2: "P",
        d2: "P",
        e2: "P",
        f2: "P",
        g2: "P",
        h2: "P",
        b1: "N",
        g1: "N",
        c3: "N",
      },
      "white",
      [
        "White has 1 piece more than at the start (1 queen, 2 rooks, 2 knights, a bishop on each colour of square) but only 0 pawns missing: each extra piece must be a pawn that was promoted.",
      ],
    ],
    [
      "two bishops on light squares with all 8 pawns (a side starts with one on each colour)",
      {
        e1: "K",
        e8: "k",
        a7: "p",
        b7: "p",
        c7: "p",
        d7: "p",
        e7: "p",
        f7: "p",
        g7: "p",
        h7: "p",
        c8: "b",
        e6: "b",
      },
      "white",
      [
        "Black has 1 piece more than at the start (1 queen, 2 rooks, 2 knights, a bishop on each colour of square) but only 0 pawns missing: each extra piece must be a pawn that was promoted.",
      ],
    ],
    [
      "kings side by side (a king never moves into check, 3.8.2)",
      { e1: "K", e2: "k" },
      "white",
      ["The kings cannot stand next to each other."],
    ],
    [
      "the side not to play in check (FIDE 3.9.2)",
      { e1: "K", e8: "k", e7: "R" },
      "white",
      [
        "Black's king is in check, but it is White's turn: the side not to play is never in check. Change the side to play, or move a piece.",
      ],
    ],
    [
      "check from three pieces at once (no move gives it)",
      { e4: "K", e8: "r", a4: "r", b1: "b", h8: "k" },
      "white",
      ["White's king is in check from 3 pieces at once: no move can give that."],
    ],
    [
      "a double check by two knights (neither could have uncovered the other)",
      { e4: "K", d6: "n", f6: "n", h8: "k" },
      "white",
      ["White's king is in check from two pieces that no single move could both have given."],
    ],
    [
      "a double check by two rooks on one line with the king",
      { e4: "K", e8: "r", e1: "r", h8: "k" },
      "white",
      ["White's king is in check from two pieces that no single move could both have given."],
    ],
    [
      "checkmate already (FIDE 5.1.1: the game is over)",
      { h8: "k", g7: "p", h7: "p", a8: "R", g1: "K" },
      "black",
      ["This is already checkmate: there is no move left to find."],
    ],
    [
      "stalemate (FIDE 5.2.1)",
      { a8: "k", b6: "Q", e1: "K" },
      "black",
      ["This is stalemate: Black has no legal move."],
    ],
    [
      "two bare kings (FIDE 5.2.2: no checkmate is possible)",
      { e1: "K", e8: "k" },
      "white",
      ["Neither side has the pieces to checkmate: the game would already be a draw. Add some pieces."],
    ],
    [
      "king and knight against king (5.2.2)",
      { e1: "K", e8: "k", b1: "N" },
      "white",
      ["Neither side has the pieces to checkmate: the game would already be a draw. Add some pieces."],
    ],
  ];
  it.each(cases)("%s", (_, placement, turn, expected) => {
    const s = pieces(placement, turn);
    expect(problems(s)).toEqual(expected);
    expect(readyFen(s)).toBeNull();
  });

  it("a legal position with a move to find has none, and is ready", () => {
    const fine: [Placement, "white" | "black"][] = [
      [startingSetup().placement, "white"],
      // A double check a discovered check can give: the knight went e6–c5, uncovering the rook.
      [{ e4: "K", e8: "r", c5: "n", h8: "k" }, "white"],
      // A promoted piece with a pawn missing: a third knight, seven pawns.
      [
        {
          e1: "K",
          e8: "k",
          a2: "P",
          b2: "P",
          c2: "P",
          d2: "P",
          e2: "P",
          f2: "P",
          g2: "P",
          b1: "N",
          g1: "N",
          c3: "N",
        },
        "white",
      ],
      // Two bishops on squares of different colours.
      [{ e1: "K", e8: "k", c1: "B", f1: "B" }, "white"],
      // King and pawn against king: a pawn can still become a queen.
      [{ e1: "K", e8: "k", e2: "P" }, "black"],
    ];
    for (const [placement, turn] of fine) {
      const s = pieces(placement, turn);
      expect(problems(s), JSON.stringify(placement)).toEqual([]);
      const fen = readyFen(s);
      expect(fen).not.toBeNull();
      // The app's own reading of positions accepts what the editor accepts.
      expect(() => positionFromFen(fen as string)).not.toThrow();
    }
  });
});
