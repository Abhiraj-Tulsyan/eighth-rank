/**
 * The examples of Tactics and mates, checked with chessops against the rules
 * of chess and against what each tactic and pattern is (as the lichess
 * puzzle themes describe them, https://lichess.org/training/themes): every
 * position is legal, every move legal, every mate a mate, every fork really
 * attacks two pieces, every pin really pins, and so on. Expected values come
 * from the rules, never from the app's own output.
 */
import {
  attacks,
  bishopAttacks,
  kingAttacks,
  knightAttacks,
  pawnAttacks,
  queenAttacks,
  ray,
} from "chessops/attacks";
import { Chess } from "chessops/chess";
import { makeFen, parseFen } from "chessops/fen";
import { makeSan } from "chessops/san";
import type { Color, Move, Square } from "chessops/types";
import { makeSquare, makeUci, parseSquare, parseUci } from "chessops/util";
import { describe, expect, it } from "vitest";
import { PATH, PATTERNS, TOPICS, type Topic, topicById } from "./topics";

const sq = (name: string): Square => parseSquare(name) as Square;
const other = (c: Color): Color => (c === "white" ? "black" : "white");
const file = (s: Square) => s & 7;
const rank = (s: Square) => s >> 3;
const sign = (n: number) => Math.sign(n);

function position(fen: string): Chess {
  const setup = parseFen(fen);
  if (setup.isErr) throw new Error(`${fen}: ${setup.error.message}`);
  const pos = Chess.fromSetup(setup.value);
  if (pos.isErr) throw new Error(`${fen}: ${pos.error.message}`);
  return pos.value;
}

function play(pos: Chess, uci: string): Move {
  const move = parseUci(uci) as Move;
  expect(pos.isLegal(move), `${uci} in ${makeFen(pos.toSetup())}`).toBe(true);
  pos.play(move);
  return move;
}

/** The example after its first `n` moves (all of them by default). */
function played(topic: Topic, n = topic.example.line.length): Chess {
  const pos = position(topic.example.fen);
  for (const uci of topic.example.line.slice(0, n)) play(pos, uci);
  return pos;
}

/** Every legal move, promotions included. */
function legalMoves(pos: Chess): string[] {
  const moves: string[] = [];
  for (const [from, dests] of pos.allDests()) {
    for (const to of dests) {
      const promotes = pos.board.getRole(from) === "pawn" && (rank(to) === 0 || rank(to) === 7);
      for (const promotion of promotes ? (["queen", "rook", "bishop", "knight"] as const) : [undefined])
        moves.push(makeUci({ from, to, promotion }));
    }
  }
  return moves;
}

function matesInOne(pos: Chess): string[] {
  return legalMoves(pos).filter((uci) => {
    const next = pos.clone();
    next.play(parseUci(uci) as Move);
    return next.isCheckmate();
  });
}

/** The pieces of `color` that attack `square`. */
function attackers(pos: Chess, square: Square, color: Color, occupied = pos.board.occupied) {
  return [...pos.kingAttackers(square, color, occupied)];
}

/** The enemy pieces (not pawns) attacked by the piece on `square`. */
function targets(pos: Chess, square: Square): Square[] {
  const piece = pos.board.get(square);
  if (!piece) return [];
  return [...attacks(piece, square, pos.board.occupied)].filter((s) => {
    const p = pos.board.get(s);
    return p && p.color !== piece.color && p.role !== "pawn";
  });
}

describe("the topics", () => {
  it("the path has the owner's steps in order, the patterns ten mates", () => {
    expect(PATH.map((t) => t.title)).toEqual([
      "Mate in 1",
      "Hanging pieces",
      "Forks",
      "Pins",
      "Skewers",
      "Discovered attacks",
      "Mate in 2",
    ]);
    expect(PATTERNS.map((t) => t.title)).toEqual([
      "Back-rank mate",
      "Smothered mate",
      "Anastasia's mate",
      "Arabian mate",
      "Hook mate",
      "Opera mate",
      "Boden's mate",
      "Double bishop mate",
      "Dovetail mate",
      "Swallow's tail mate",
    ]);
  });

  it("ids are unique, stable in shape, and found again by id", () => {
    const all = [...PATH, ...PATTERNS];
    expect(new Set(all.map((t) => t.id)).size).toBe(all.length);
    for (const t of all) {
      expect(t.id).toMatch(/^[a-z0-9-]{1,40}$/);
      expect(topicById(t.id)?.topic).toBe(t);
    }
    expect(topicById("mate-in-1")?.part).toBe("path");
    expect(topicById("opera")?.part).toBe("patterns");
    expect(topicById("legal")).toBeUndefined();
    expect(TOPICS.path).toBe(PATH);
  });

  it("the tactics leave mates out, rated for beginners; the mates take their whole theme", () => {
    for (const t of PATH) {
      expect(t.puzzles.maxRating).toBe(999);
      expect(t.puzzles.without).toEqual(t.id.startsWith("mate-in") ? [] : ["mate"]);
    }
    for (const t of PATTERNS)
      expect(t.puzzles).toEqual({ themes: [t.puzzles.themes[0]], without: [], maxRating: 1399 });
  });

  it.each([...PATH, ...PATTERNS].map((t) => [t.title, t] as const))(
    "%s: a legal position, legal moves, a legal end, and the caption names the move",
    (_, topic) => {
      const start = position(topic.example.fen);
      expect(start.isEnd()).toBe(false);
      const pos = start.clone();
      const sans: string[] = [];
      for (const uci of topic.example.line) {
        sans.push(makeSan(pos, parseUci(uci) as Move));
        play(pos, uci);
      }
      position(makeFen(pos.toSetup())); // the end is a legal position too
      const first = sans[0] as string;
      const named = topic.example.show === "end" ? first : first.replace(/[+#]$/, "");
      expect(topic.example.caption).toContain(named);
      // The board starts with the side to move at the bottom: the side that finds the move.
      expect(start.turn).toBe("white");
    },
  );
});

describe("the puzzle path's examples show their tactic", () => {
  const topic = (id: string) => topicById(id)?.topic as Topic;

  it("Mate in 1: the move mates, and it is the only one", () => {
    const t = topic("mate-in-1");
    expect(played(t).isCheckmate()).toBe(true);
    expect(matesInOne(position(t.example.fen))).toEqual([...t.example.line]);
  });

  it("Hanging pieces: the piece taken had no defender, and nothing can take back", () => {
    const t = topic("hanging-pieces");
    const before = position(t.example.fen);
    const move = parseUci(t.example.line[0] as string) as Move & { to: Square };
    const taken = before.board.get(move.to);
    expect(taken?.color).toBe("black");
    expect(taken?.role).toBe("knight");
    expect(attackers(before, move.to, "black")).toEqual([]);
    const pos = played(t);
    expect(legalMoves(pos).filter((uci) => uci.slice(2, 4) === makeSquare(move.to))).toEqual([]);
  });

  it("Forks: the knight checks and attacks the rook; the king moves and the rook is taken", () => {
    const t = topic("forks");
    const pos = played(t, 1);
    expect(pos.isCheck()).toBe(true);
    const fork = sq("c7");
    expect(new Set(targets(pos, fork).map(makeSquare))).toEqual(new Set(["e8", "a8"]));
    expect(pos.board.getRole(sq("a8"))).toBe("rook");
    // Whatever the king does, the rook is still attacked and still on a8.
    for (const reply of legalMoves(pos)) {
      const next = pos.clone();
      next.play(parseUci(reply) as Move);
      expect(next.isLegal(parseUci("c7a8") as Move), reply).toBe(true);
    }
    const end = played(t);
    expect(end.board.get(sq("a8"))).toMatchObject({ color: "white", role: "knight" });
  });

  it("Pins: the queen is pinned to its king and may only move along the line", () => {
    const t = topic("pins");
    const pos = played(t, 1);
    const queen = sq("d5");
    expect(pos.ctx().blockers.has(queen)).toBe(true);
    const line = [...ray(sq("c4"), sq("g8"))];
    const queenMoves = legalMoves(pos).filter((uci) => uci.startsWith("d5"));
    expect(queenMoves.length).toBeGreaterThan(0);
    expect(queenMoves.sort()).toEqual(["d5c4", "d5e6", "d5f7"]);
    for (const uci of queenMoves) expect(line.map(makeSquare)).toContain(uci.slice(2, 4));
    // Free of the pin, the queen would have many more squares.
    const unpinned = position(t.example.fen.replace(" w ", " b ")); // before Bc4, Black to move
    expect(legalMoves(unpinned).filter((uci) => uci.startsWith("d5")).length).toBeGreaterThan(
      queenMoves.length,
    );
    // Taking the bishop loses the queen to the pawn on b3.
    expect(attackers(pos, sq("c4"), "white").map(makeSquare)).toEqual(["b3"]);
  });

  it("Skewers: the rook checks the king, the queen behind it on the same line is taken", () => {
    const t = topic("skewers");
    const pos = played(t, 1);
    expect(pos.isCheck()).toBe(true);
    const [rook, king, queen] = [sq("h5"), sq("d5"), sq("a5")];
    expect(pos.board.getRole(queen)).toBe("queen");
    // Attacker, king, then the queen behind it, on one line.
    expect(rank(rook)).toBe(rank(king));
    expect(rank(queen)).toBe(rank(king));
    expect(file(queen) < file(king) && file(king) < file(rook)).toBe(true);
    // The queen can neither take the rook nor block: every reply is a king move, after which Rxa5 is legal.
    for (const reply of legalMoves(pos)) {
      expect(reply.startsWith("d5"), reply).toBe(true);
      const next = pos.clone();
      next.play(parseUci(reply) as Move);
      expect(next.isLegal(parseUci("h5a5") as Move), reply).toBe(true);
    }
  });

  it("Discovered attacks: the knight checks and uncovers the bishop's attack on the queen", () => {
    const t = topic("discovered-attacks");
    const before = position(t.example.fen);
    expect(targets(before, sq("b2"))).toEqual([]);
    const pos = played(t, 1);
    expect(pos.isCheck()).toBe(true);
    expect([...pos.ctx().checkers].map(makeSquare)).toEqual(["c6"]);
    expect(targets(pos, sq("b2")).map(makeSquare)).toEqual(["g7"]);
    for (const reply of legalMoves(pos)) {
      const next = pos.clone();
      next.play(parseUci(reply) as Move);
      expect(next.isLegal(parseUci("b2g7") as Move), reply).toBe(true);
    }
  });

  it("Mate in 2: no mate in one, and after the first move every defence allows mate", () => {
    const t = topic("mate-in-2");
    expect(matesInOne(position(t.example.fen))).toEqual([]);
    const pos = played(t, 1);
    const replies = legalMoves(pos);
    expect(replies).toEqual(["c8d8"]); // the rook must take
    for (const reply of replies) {
      const next = pos.clone();
      next.play(parseUci(reply) as Move);
      expect(matesInOne(next).length, reply).toBeGreaterThan(0);
    }
    expect(played(t).isCheckmate()).toBe(true);
  });
});

/** The mate at the end of a pattern's example, and what is around the king. */
function mate(id: string) {
  const topic = topicById(id)?.topic as Topic;
  const pos = played(topic);
  expect(pos.isCheckmate()).toBe(true);
  const mated = pos.turn;
  const mater = other(mated);
  const king = pos.board.kingOf(mated) as Square;
  const checkers = [...pos.ctx().checkers];
  expect(checkers).toHaveLength(1);
  const checker = checkers[0] as Square;
  const neighbours = [...kingAttacks(king)];
  const own = (s: Square) => pos.board.getColor(s) === mated;
  const covered = (s: Square) => attackers(pos, s, mater, pos.board.occupied.without(king)).length > 0;
  const defended = (s: Square) => attackers(pos, s, mater).length > 0;
  const backRank = mated === "white" ? 0 : 7;
  const forward = mated === "white" ? 1 : -1;
  return {
    pos,
    mated,
    mater,
    king,
    checker,
    role: pos.board.getRole(checker),
    neighbours,
    own,
    covered,
    defended,
    backRank,
    forward,
  };
}

const knightsOf = (m: ReturnType<typeof mate>) => [...m.pos.board.pieces(m.mater, "knight")];
const bishopsOf = (m: ReturnType<typeof mate>) => [...m.pos.board.pieces(m.mater, "bishop")];
const adjacent = (a: Square, b: Square) => kingAttacks(a).has(b);
/** +1 for a "/" diagonal, -1 for a "\" one. */
const slope = (a: Square, b: Square) => sign(file(b) - file(a)) * sign(rank(b) - rank(a));

describe("the checkmate patterns' final positions are mate, and the pattern they are named after", () => {
  it("Back-rank mate: a rook on the king's first rank; its own pawns in front block it in", () => {
    const m = mate("back-rank");
    expect(rank(m.king)).toBe(m.backRank);
    expect(["rook", "queen"]).toContain(m.role);
    expect(rank(m.checker)).toBe(m.backRank);
    const front = m.neighbours.filter((s) => rank(s) === m.backRank + m.forward);
    expect(front).toHaveLength(3);
    for (const s of front) expect(m.pos.board.get(s)).toMatchObject({ color: m.mated, role: "pawn" });
  });

  it("Smothered mate: a knight checks; every square around the king holds its own piece", () => {
    const m = mate("smothered");
    expect(m.role).toBe("knight");
    for (const s of m.neighbours) expect(m.own(s), makeSquare(s)).toBe(true);
  });

  it("Anastasia's mate: on the edge, the rook checks along it, the knight guards beside, a pawn blocks", () => {
    const m = mate("anastasia");
    expect([0, 7]).toContain(file(m.king));
    expect(m.role).toBe("rook");
    expect(file(m.checker)).toBe(file(m.king));
    const knight = knightsOf(m)[0] as Square;
    const guarded = m.neighbours.filter((s) => knightAttacks(knight).has(s));
    expect(guarded.length).toBeGreaterThanOrEqual(2);
    expect(m.neighbours.some((s) => m.pos.board.get(s)?.role === "pawn" && m.own(s))).toBe(true);
  });

  it("Arabian mate: king in the corner, the rook next to it, guarded by the knight", () => {
    const m = mate("arabian");
    expect([0, 7]).toContain(file(m.king));
    expect([0, 7]).toContain(rank(m.king));
    expect(m.role).toBe("rook");
    expect(adjacent(m.checker, m.king)).toBe(true);
    const knight = knightsOf(m)[0] as Square;
    expect(knightAttacks(knight).has(m.checker)).toBe(true);
    // The knight also takes the last free square (the rook covers the others).
    const rookCovers = attacks(
      { color: m.mater, role: "rook" },
      m.checker,
      m.pos.board.occupied.without(m.king),
    );
    const left = m.neighbours.filter((s) => s !== m.checker && !rookCovers.has(s));
    expect(left.length).toBeGreaterThan(0);
    for (const s of left) expect(knightAttacks(knight).has(s)).toBe(true);
  });

  it("Hook mate: the pawn guards the knight, the knight the rook next to the king; the king's own pawn blocks", () => {
    const m = mate("hook");
    expect(m.role).toBe("rook");
    expect(adjacent(m.checker, m.king)).toBe(true);
    expect(file(m.checker) === file(m.king) || rank(m.checker) === rank(m.king)).toBe(true);
    const knight = knightsOf(m).find((k) => knightAttacks(k).has(m.checker)) as Square;
    expect(knight).toBeDefined();
    const pawnGuards = [...m.pos.board.pieces(m.mater, "pawn")].filter((p) =>
      pawnAttacks(m.mater, p).has(knight),
    );
    expect(pawnGuards.length).toBe(1);
    expect(m.neighbours.some((s) => m.pos.board.get(s)?.role === "pawn" && m.own(s))).toBe(true);
  });

  it("Opera mate: a rook on the back rank, guarded from afar by a bishop (Morphy, Paris 1858)", () => {
    const m = mate("opera");
    expect(rank(m.king)).toBe(m.backRank);
    expect(m.role).toBe("rook");
    expect(rank(m.checker)).toBe(m.backRank);
    const guards = attackers(m.pos, m.checker, m.mater);
    expect(guards.map((s) => m.pos.board.getRole(s))).toEqual(["bishop"]);
    expect(adjacent(guards[0] as Square, m.checker)).toBe(false);
    // The game's final position (Morphy – Duke Karl and Count Isouard).
    expect(makeFen(m.pos.toSetup())).toBe("1n1Rkb1r/p4ppp/4q3/4p1B1/4P3/8/PPP2PPP/2K5 b k - 1 17");
  });

  it("Boden's mate: two bishops on crossing diagonals; the king boxed in by its own pieces", () => {
    const m = mate("boden");
    expect(m.role).toBe("bishop");
    const helper = bishopsOf(m).find((b) => b !== m.checker) as Square;
    const covers = m.neighbours.filter((s) =>
      bishopAttacks(helper, m.pos.board.occupied.without(m.king)).has(s),
    );
    expect(covers.length).toBeGreaterThan(0);
    for (const s of covers) expect(slope(helper, s)).toBe(-slope(m.checker, m.king));
    expect(m.neighbours.filter(m.own).length).toBeGreaterThanOrEqual(2);
  });

  it("Double bishop mate: two bishops on neighbouring, parallel diagonals; the king's own pawn blocks", () => {
    const m = mate("double-bishop");
    expect(m.role).toBe("bishop");
    const helper = bishopsOf(m).find((b) => b !== m.checker) as Square;
    const covers = m.neighbours.filter((s) =>
      bishopAttacks(helper, m.pos.board.occupied.without(m.king)).has(s),
    );
    expect(covers.length).toBeGreaterThan(0);
    for (const s of covers) expect(slope(helper, s)).toBe(slope(m.checker, m.king));
    // Neighbouring diagonals: the two bishops stand on squares of different colours.
    expect((file(helper) + rank(helper)) % 2).not.toBe((file(m.checker) + rank(m.checker)) % 2);
    expect(m.neighbours.some((s) => m.pos.board.get(s)?.role === "pawn" && m.own(s))).toBe(true);
  });

  /** The king's neighbours the queen does not reach (the king taken off the board). */
  const outOfQueensReach = (m: ReturnType<typeof mate>) => {
    const reach = queenAttacks(m.checker, m.pos.board.occupied.without(m.king));
    return m.neighbours.filter((s) => s !== m.checker && !reach.has(s));
  };

  it("Dovetail mate: a guarded queen diagonally next to the king; its own pieces fill the two squares she misses", () => {
    const m = mate("dovetail");
    expect(m.role).toBe("queen");
    expect(Math.abs(file(m.checker) - file(m.king))).toBe(1);
    expect(Math.abs(rank(m.checker) - rank(m.king))).toBe(1);
    expect(m.defended(m.checker)).toBe(true);
    const missed = outOfQueensReach(m);
    expect(missed).toHaveLength(2);
    for (const s of missed) expect(m.own(s), makeSquare(s)).toBe(true);
  });

  it("Swallow's tail mate: a guarded queen straight in front of the king; its own pieces on the two squares diagonally behind", () => {
    const m = mate("swallows-tail");
    expect(m.role).toBe("queen");
    const [df, dr] = [file(m.checker) - file(m.king), rank(m.checker) - rank(m.king)];
    expect(Math.abs(df) + Math.abs(dr)).toBe(1);
    expect(m.defended(m.checker)).toBe(true);
    // Behind the king (away from the queen), one square to each side.
    const behind = [-1, 1].map((side) =>
      dr !== 0 ? m.king + side - dr * 8 : m.king + (side * 8 - df),
    ) as Square[];
    for (const s of behind) expect(m.own(s), makeSquare(s)).toBe(true);
    expect(new Set(outOfQueensReach(m))).toEqual(new Set(behind));
  });

  it("every escape square of every pattern is covered or blocked (what mate means)", () => {
    for (const t of PATTERNS) {
      const m = mate(t.id);
      for (const s of m.neighbours) expect(m.own(s) || m.covered(s), `${t.id} ${makeSquare(s)}`).toBe(true);
    }
  });
});
