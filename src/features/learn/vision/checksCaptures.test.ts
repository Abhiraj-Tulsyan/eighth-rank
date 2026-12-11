/**
 * Checks and captures, against positions worked out by hand from the FIDE
 * Laws (Art. 3: how the pieces move, castling 3.8.2, en passant 3.7.4,
 * promotion 3.7.5; no move may leave one's own king in check, 3.9) and
 * against the published perft tables (chessprogramming.org, "Perft Results":
 * moves, captures and checks at depth 1).
 */
import { describe, expect, it } from "vitest";
import { positionFromFen } from "@/features/game/game";
import {
  decodeHunt,
  encodeHunt,
  HUNT_POSITIONS,
  hasPromotion,
  huntItems,
  huntPosition,
  huntResult,
  huntSentence,
  huntSets,
  judgeTry,
  parsePositions,
  whyNotLegal,
} from "./checksCaptures";

const sans = (list: { san: string }[]) => list.map((m) => m.san).sort();
const keys = (list: { key: string }[]) => list.map((m) => m.key).sort();

/**
 * White: Ke1, Rh1 (may castle short), pawn e5; Black: Kf8, pawn d5 just
 * played from d7 (en passant square d6). White's 17 moves: king d1, d2, e2,
 * f1, f2 and O-O; rook g1, f1, h2–h8; pawn e6 and exd6.
 * Checks on f8: O-O+ and Rf1+ (the f-file is open), Rh8+ (along the 8th rank).
 * Captures: exd6 en passant only; castling takes nothing.
 */
const CASTLE_EP = "5k2/8/8/3pP3/8/8/8/4K2R w K d6 0 1";

/**
 * White: Ka1, Re1, Ne4, pawn c4; Black: Ke8, Bg5, pawn d5. The knight stands
 * between rook and king: each of its 8 moves uncovers the rook (a discovered
 * check), and Nd6 and Nf6 check with the knight too (double check). Nxg5+ is
 * a check and a capture; cxd5 a capture only. Moves: king a2, b1, b2; rook b1,
 * c1, d1, f1, g1, h1, e2, e3; the knight's 8; c5 and cxd5: 21.
 */
const DISCOVERED = "4k3/8/8/3p2b1/2P1N3/8/8/K3R3 w - - 0 1";

/**
 * White: Kh1, pawn e7; Black: Kf6, Rd8. e8 promotes: only a knight there
 * attacks f6, so e8=N+ is a check, once. exd8 promotes with a capture: a
 * queen (or bishop) on d8 checks along d8–e7–f6. Moves: king g1, g2, h2, and
 * the two pawn moves (each one move whatever the pawn becomes).
 */
const PROMOTION = "3r4/4P3/5k2/8/8/8/8/7K w - - 0 1";

/**
 * White: Ke1, Ne4, Ra2; Black: Kh7, Re8. The knight is pinned on the e-file:
 * Nf6 and Ng5 would attack h7 but are not legal. Checks: Ra7+ (7th rank) and
 * Rh2+ (h-file). No captures. Moves: king d1, d2, e2, f1, f2; rook a1, a3–a8,
 * b2–h2 (rank 2 is empty): 5 + 7 + 7 = 19.
 */
const PINNED = "4r3/7k/8/8/4N3/8/R7/4K3 w - - 0 1";

describe("the checks and captures of a position", () => {
  it("castling can give check but never captures; en passant captures", () => {
    const s = huntSets(CASTLE_EP);
    expect(s.moves).toHaveLength(17);
    expect(sans(s.checks)).toEqual(["O-O+", "Rf1+", "Rh8+"]);
    expect(keys(s.checks)).toEqual(["e1g1", "h1f1", "h1h8"]);
    expect(sans(s.captures)).toEqual(["exd6"]);
    expect(s.captures[0]?.takes).toBe("the pawn on d5 en passant");
  });

  it("a discovered check and a double check; a check that captures is in both lists", () => {
    const s = huntSets(DISCOVERED);
    expect(s.moves).toHaveLength(21);
    expect(sans(s.checks)).toEqual(["Nc3+", "Nc5+", "Nd2+", "Nd6+", "Nf2+", "Nf6+", "Ng3+", "Nxg5+"]);
    expect(sans(s.captures)).toEqual(["Nxg5+", "cxd5"]);
    expect(s.captures.find((m) => m.san === "Nxg5+")?.takes).toBe("the bishop on g5");
    // Nd6 and Nf6: the rook and the knight both give check.
    for (const key of ["e4d6", "e4f6"]) {
      const pos = positionFromFen(DISCOVERED);
      pos.play({ from: 28, to: key === "e4d6" ? 43 : 45 });
      expect(pos.ctx().checkers.size()).toBe(2);
    }
  });

  it("a promotion is one move, a check if any piece it may become gives check", () => {
    const s = huntSets(PROMOTION);
    expect(s.moves.map((m) => m.key).sort()).toEqual(["e7d8", "e7e8", "h1g1", "h1g2", "h1h2"]);
    expect(sans(s.checks)).toEqual(["e8=N+", "exd8=Q+"]);
    expect(sans(s.captures)).toEqual(["exd8=Q+"]);
    expect(hasPromotion(PROMOTION, s)).toBe(true);
    expect(hasPromotion(CASTLE_EP, huntSets(CASTLE_EP))).toBe(false);
  });

  it("a pinned piece's check is not a legal move, so it is not counted", () => {
    const s = huntSets(PINNED);
    expect(s.moves).toHaveLength(19);
    expect(s.moves.some((m) => m.from === "e4")).toBe(false);
    expect(sans(s.checks)).toEqual(["Ra7+", "Rh2+"]);
    expect(s.captures).toEqual([]);
  });

  it("matches the published perft tables at depth 1 (moves, captures, checks)", () => {
    // chessprogramming.org "Perft Results": no promotions at depth 1 in these, so moves are from-to pairs.
    const table = [
      ["rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", 20, 0, 0],
      ["r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", 48, 8, 0], // Kiwipete
      ["8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", 14, 1, 2], // position 3
      ["r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1", 6, 0, 0], // position 4
    ] as const;
    for (const [fen, moves, captures, checks] of table) {
      const s = huntSets(fen);
      expect([s.moves.length, s.captures.length, s.checks.length], fen).toEqual([moves, captures, checks]);
    }
    // Position 3: Rxf4+ takes the f4 pawn and checks along the 4th rank; g3+ checks with the pawn.
    const s = huntSets("8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1");
    expect(sans(s.checks)).toEqual(["Rxf4+", "g3+"]);
    expect(sans(s.captures)).toEqual(["Rxf4+"]);
  });
});

describe("a move tried on the board", () => {
  it("a check is found once; castling may be played onto the rook; it is not a capture", () => {
    const s = huntSets(CASTLE_EP);
    expect(judgeTry(CASTLE_EP, s, "checks", [], "e1", "g1")).toMatchObject({
      key: "e1g1",
      verdict: "found",
      text: "O-O+ gives check.",
    });
    expect(judgeTry(CASTLE_EP, s, "checks", ["e1g1"], "e1", "h1")).toMatchObject({
      key: "e1g1",
      verdict: "again",
      text: "You found O-O+ already.",
    });
    expect(judgeTry(CASTLE_EP, s, "captures", [], "e1", "g1")).toMatchObject({
      verdict: "wrong",
      text: "O-O+ gives check but takes nothing.",
    });
  });

  it("en passant is a capture; in the checks a capture is told to wait; a quiet move is neither", () => {
    const s = huntSets(CASTLE_EP);
    expect(judgeTry(CASTLE_EP, s, "captures", [], "e5", "d6")).toMatchObject({
      verdict: "found",
      text: "exd6 takes the pawn on d5 en passant.",
    });
    expect(judgeTry(CASTLE_EP, s, "checks", [], "e5", "d6").text).toBe(
      "exd6 is a capture, not a check. Captures come next.",
    );
    expect(judgeTry(CASTLE_EP, s, "checks", [], "e5", "e6")).toMatchObject({
      verdict: "wrong",
      text: "e6 is not a check.",
    });
    expect(judgeTry(CASTLE_EP, s, "captures", [], "e5", "e6").text).toBe("e6 is not a capture.");
  });

  it("a move that is not legal is a wrong try, with the rule it breaks", () => {
    const s = huntSets(PINNED);
    expect(judgeTry(PINNED, s, "checks", [], "e4", "f6")).toMatchObject({
      key: null,
      verdict: "wrong",
      text: "Moving your knight from e4 to f6 would leave your king in check, so it is not a legal move.",
    });
    expect(whyNotLegal(PINNED, "e1", "g1")).toBe("Castling is not allowed here.");
    expect(whyNotLegal(CASTLE_EP, "h1", "g2")).toBe("A rook cannot move from h1 to g2.");
    expect(whyNotLegal(CASTLE_EP, "e1", "e3")).toBe("A king cannot move from e1 to e3.");
    expect(whyNotLegal(CASTLE_EP, "a1", "a2")).toBe("There is no piece on a1.");
    // Position 3: the black pawn on c7 guards b6.
    expect(whyNotLegal("8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", "a5", "b6")).toBe(
      "Your king cannot go to b6: it would be in check there.",
    );
  });

  it("a promotion is tried by moving the pawn to the last rank, whatever it would become", () => {
    const s = huntSets(PROMOTION);
    expect(judgeTry(PROMOTION, s, "checks", [], "e7", "e8").text).toBe("e8=N+ gives check.");
    expect(judgeTry(PROMOTION, s, "captures", [], "e7", "d8").text).toBe("exd8=Q+ takes the rook on d8.");
  });
});

describe("a position's result", () => {
  it("is saved as the moves found and the wrong tries, and read back", () => {
    const answer = { checks: ["e1g1", "h1h8"], captures: ["e5d6"], wrong: 2 };
    expect(encodeHunt(answer)).toBe("checks e1g1 h1h8; captures e5d6; wrong 2");
    expect(decodeHunt(encodeHunt(answer))).toEqual(answer);
    expect(decodeHunt(encodeHunt({ checks: [], captures: [], wrong: 0 }))).toEqual({
      checks: [],
      captures: [],
      wrong: 0,
    });
  });

  it("names what was missed; everything found with no wrong try is right", () => {
    const s = huntSets(CASTLE_EP);
    const missed = huntResult(s, { checks: ["e1g1", "h1h8"], captures: [], wrong: 1 });
    expect(missed.perfect).toBe(false);
    expect(sans(missed.missed.checks)).toEqual(["Rf1+"]);
    expect(huntSentence(missed)).toBe(
      "You found 2 of 3 checks and 0 of 1 capture; you missed Rf1+ and exd6; 1 wrong try.",
    );
    const all = huntResult(s, { checks: ["e1g1", "h1f1", "h1h8"], captures: ["e5d6"], wrong: 0 });
    expect(all.perfect).toBe(true);
    expect(huntSentence(all)).toBe("You found all 3 checks and the one capture.");
    // A wrong try alone spoils it; a move both a check and a capture, missed, is named once.
    expect(huntResult(s, { checks: ["e1g1", "h1f1", "h1h8"], captures: ["e5d6"], wrong: 3 }).perfect).toBe(
      false,
    );
    const both = huntResult(huntSets(DISCOVERED), { checks: [], captures: ["c4d5"], wrong: 0 });
    expect(huntSentence(both)).toMatch(/you missed .*Nxg5\+/);
    expect(huntSentence(both).match(/Nxg5\+/g)).toHaveLength(1);
  });
});

describe("the drill's positions", () => {
  it("are 500 real positions, half with each side to move, each with 2–6 checks and 2–8 captures", () => {
    expect(HUNT_POSITIONS).toHaveLength(500);
    expect(huntItems("white")).toHaveLength(250);
    expect(huntItems("black")).toHaveLength(250);
    expect(new Set(HUNT_POSITIONS.map((p) => p.id)).size).toBe(500);
    for (const p of HUNT_POSITIONS) {
      const pos = positionFromFen(p.fen); // a legal, reachable position
      expect(pos.turn, p.id).toBe(p.side);
      expect(pos.isCheck(), p.id).toBe(false);
      // The last move was the opponent's: their piece stands where it went.
      expect(pos.board.get(squareIndex(p.last[1]))?.color, p.id).not.toBe(p.side);
      const s = huntSets(p.fen);
      expect(s.checks.length, p.id).toBeGreaterThanOrEqual(2);
      expect(s.checks.length, p.id).toBeLessThanOrEqual(6);
      expect(s.captures.length, p.id).toBeGreaterThanOrEqual(2);
      expect(s.captures.length, p.id).toBeLessThanOrEqual(8);
    }
    expect(huntPosition(HUNT_POSITIONS[0]?.id ?? "")).toBe(HUNT_POSITIONS[0]);
    expect(huntPosition("nope")).toBeUndefined();
  });

  it("are read from the file's lines, the side from the FEN", () => {
    expect(parsePositions("id\tfen\tlast\nabc\t8/8/8/8/8/8/8/K6k b - - 0 1\ta2a1\n\n")).toEqual([
      { id: "abc", fen: "8/8/8/8/8/8/8/K6k b - - 0 1", last: ["a2", "a1"], side: "black" },
    ]);
  });
});

function squareIndex(square: string): number {
  return square.charCodeAt(0) - 97 + 8 * (Number(square[1]) - 1);
}
