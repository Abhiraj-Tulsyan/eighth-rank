/**
 * What a line wins or loses. First small positions where the count follows
 * from the rules; then 220 bad moves of real games with Stockfish's own lines
 * (fixtures/coach-lines.tsv), where each sentence of the coach is checked
 * against the board by counting the pieces before and after its moves.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Chess, normalizeMove } from "chessops/chess";
import { parseSan } from "chessops/san";
import type { NormalMove, Role } from "chessops/types";
import { makeSquare, opposite, parseSquare, parseUci } from "chessops/util";
import { describe, expect, it } from "vitest";
import type { Score } from "@/engine/uciInfo";
import { positionFromFen } from "@/features/game/game";
import { mirrorFen, mirrorText, mirrorUci, unnumbered } from "@/test/chessMirror";
import { explainMove } from "./coach";
import { isQuiet, outcomeOfLine } from "./outcome";

function outcome(fen: string, ucis: string, begin = 0) {
  const start = positionFromFen(fen);
  const at = start.clone();
  const line = ucis.split(" ").map((uci) => {
    const move = normalizeMove(at, parseUci(uci) as NormalMove) as NormalMove;
    if (!at.isLegal(move)) throw new Error(`${uci} is not legal`);
    at.play(move);
    return move;
  });
  const result = outcomeOfLine(start, line, start.turn, 9, begin);
  const names = (taken: { role: Role; square: number | null }[]) =>
    taken.map((t) => (t.square === null ? t.role : `${t.role} ${makeSquare(t.square)}`)).join(", ");
  return result && { ...result, lost: names(result.lost), won: names(result.won) };
}

describe("nothing is left to take", () => {
  it.each([
    ["the start of a game", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", true],
    ["the side to move is in check", "4k3/8/8/8/8/8/4r3/4K3 w - - 0 1", false],
    ["a knight can be taken for nothing", "4k3/8/8/3n4/4P3/8/8/4K3 w - - 0 1", false],
    ["the queen could take a pawn, and would be taken", "4k3/2p5/3p4/8/8/8/3Q4/4K3 w - - 0 1", true],
    ["a queen hangs, but it is the other side's move", "4k3/8/8/3Q4/4p3/8/8/4K3 w - - 0 1", false],
  ])("%s", (_, fen, quiet) => {
    expect(isQuiet(positionFromFen(fen))).toBe(quiet);
  });
});

describe("the result of a line", () => {
  it("is not told while pieces are still being taken", () => {
    // Rook takes rook, and the king has not taken back yet.
    expect(outcome("3rk3/8/8/8/8/8/8/3RK3 w - - 0 1", "d1d8")).toBeNull();
    expect(outcome("3rk3/8/8/8/8/8/8/3RK3 w - - 0 1", "d1d8 e8d8")).toMatchObject({
      net: 0,
      lost: "",
      won: "",
    });
  });

  it("names what went for good, and stops at the last capture", () => {
    // Rook takes knight, pawn takes rook; then two quiet moves.
    expect(outcome("4k3/2p5/3n4/8/8/8/8/3RK3 w - - 0 1", "d1d6 c7d6 e1e2 e8e7")).toMatchObject({
      net: -2,
      plies: 2,
      lost: "rook",
      won: "knight d6",
    });
  });

  it("names a piece without its square once it has moved, but knows where the first move put it", () => {
    const fen = "4k3/8/2p5/8/8/2N5/8/4K3 w - - 0 1";
    expect(outcome(fen, "c3d5 c6d5")).toMatchObject({ net: -3, lost: "knight" });
    expect(outcome(fen, "c3d5 c6d5", 1)).toMatchObject({ net: -3, lost: "knight d5" });
  });

  it("names the most valuable piece first, whatever fell first", () => {
    const line = "d1d5 e8f8 d5a8 f8e7 a8h8";
    expect(outcome("4k2r/8/8/3n4/8/8/8/3QK3 w - - 0 1", line)).toMatchObject({
      net: 8,
      won: "rook h8, knight d5",
    });
  });

  it("counts a pawn taken in passing", () => {
    expect(outcome("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1", "e5d6 e8f7 e1e2")).toMatchObject({
      net: 1,
      plies: 1,
      won: "pawn d5",
    });
  });

  it("does not take castling for a capture", () => {
    expect(outcome("4k3/8/8/8/8/8/8/4K2R w K - 0 1", "e1g1 e8e7")).toMatchObject({
      net: 0,
      lost: "",
      won: "",
    });
  });

  it("does not count what the other side can take straight back, even when the line waits with it", () => {
    // Black's pawn takes on d4, White develops first and the queen takes it back later, or never.
    const fen = "4k3/2p3p1/8/2p5/3P4/8/8/3QK1N1 b - - 0 1";
    expect(outcome(fen, "c5d4 g1f3 g7g6 d1d4")).toMatchObject({ net: 0, plies: 4 });
    expect(outcome(fen, "c5d4 g1f3 g7g6")).toBeNull();
  });

  it("ends even when the pieces came back: nothing was won", () => {
    const line = "d2d4 e4d3 e1d2 e8d7 d2d3";
    expect(outcome("4k3/8/8/8/4p3/8/3P4/4K3 w - - 0 1", line)).toMatchObject({ net: 0, lost: "", won: "" });
  });

  it("reads no further than a pawn that becomes less than a queen", () => {
    expect(outcome("8/P6k/8/8/8/8/8/4K3 w - - 0 1", "a7a8r h7g7")).toBeNull();
    expect(outcome("8/P6k/8/8/8/8/8/4K3 w - - 0 1", "e1e2 h7g7 a7a8r")).toMatchObject({
      net: 0,
      promoted: null,
    });
  });

  it("tells of a new queen, and of a pawn when the new queen is taken again", () => {
    expect(outcome("8/P6k/8/8/8/8/8/4K3 w - - 0 1", "a7a8q h7g7")).toMatchObject({
      net: 8,
      plies: 1,
      promoted: { color: "white" },
    });
    expect(outcome("1r6/P6k/8/8/8/8/8/4K3 w - - 0 1", "a7a8q b8a8 e1e2")).toMatchObject({
      net: -1,
      promoted: null,
      lost: "pawn",
    });
    // The same when it is taken after a move of its own.
    expect(outcome("8/P6k/4b3/8/8/8/8/4K3 w - - 0 1", "a7a8q h7g7 a8a2 e6a2 e1e2")).toMatchObject({
      net: -1,
      promoted: null,
      lost: "pawn",
    });
  });
});

const VALUE: Record<string, number> = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9, king: 0 };
const NUMBER: Record<string, number> = { a: 1, two: 2, three: 3, four: 4, five: 5 };

/** The worth of "your rook on d8 and a knight", "a rook and two pawns", "two of your pawns". */
function worth(words: string): number {
  const pawns = /\b(two|three|four|five)\b.* pawns/.exec(words);
  const rest = pawns ? words.replace(pawns[0], "") : words;
  const single = rest.match(/pawn|knight|bishop|rook|queen/g) ?? [];
  return (NUMBER[pawns?.[1] ?? ""] ?? 0) + single.reduce((sum, role) => sum + (VALUE[role] as number), 0);
}

function points(pos: Chess, side: "white" | "black"): number {
  let sum = 0;
  for (const s of pos.board[side]) sum += VALUE[pos.board.getRole(s) as Role] as number;
  return sum;
}

const SENTENCE =
  /^(?:(?:White|Black) can now win (?<lost>.+?)(?: for (?<swapWon>.+))?|You could have won (?<gain>.+) for (?<price>.+)|You could have won (?<won>.+)|(?:White|Black) can now (?:get a new|turn a pawn into a) (?<theirNew>\w+)|You could have (?:got a new|turned a pawn into a) (?<ourNew>\w+)): (?<line>[^:]+)\.$/;

const score = (text: string): Score =>
  text.startsWith("#") ? { kind: "mate", value: Number(text.slice(1)) } : { kind: "cp", value: Number(text) };

describe("the coach's sentences about real games, counted on the board", () => {
  const rows = readFileSync(join(__dirname, "../../test/fixtures/coach-lines.tsv"), "utf8")
    .trim()
    .split("\n")
    .map((row) => row.split("\t") as [string, string, string, string, string, string]);

  const explain = ([fen, played, before, bestLine, after, reply]: (typeof rows)[number], mirror: boolean) => {
    const uci = mirror ? mirrorUci : (x: string) => x;
    const start = mirror ? mirrorFen(fen) : fen;
    const { turn } = positionFromFen(start);
    const best = bestLine.split(" ").map(uci);
    const line = reply.split(" ").map(uci);
    return explainMove({
      fenBefore: start,
      played: uci(played),
      before: { score: score(before), turn, depth: 15, best: best[0] as string, line: best },
      after: { score: score(after), turn: opposite(turn), depth: 15, best: line[0] as string, line },
    });
  };

  it("every piece named stands there, every move is legal, and the count at the end is as said", () => {
    const told: Record<string, number> = {};
    for (const row of rows) {
      const reason = explain(row, false);
      const said = SENTENCE.exec(reason?.text ?? "")?.groups;
      if (!said || !reason) throw new Error(`not a sentence about material: ${reason?.text}`);
      told[reason.key] = (told[reason.key] ?? 0) + 1;
      expect(unnumbered(mirrorText(explain(row, true)?.text ?? ""))).toBe(unnumbered(reason.text));

      const start = positionFromFen(row[0]);
      const us = start.turn;
      const at = start.clone();
      if (reason.key === "losesLater") at.play(normalizeMove(at, parseUci(row[1]) as NormalMove));
      const names = said.lost ?? said.won ?? "";
      for (const [, role, square] of names.matchAll(/(\w+) on ([a-h][1-8])/g)) {
        const owner = said.won ? opposite(us) : us;
        expect(at.board.get(parseSquare(square as string) as number), reason.text).toMatchObject({
          role,
          color: owner,
        });
      }
      let last = 0;
      for (const san of unnumbered(said.line as string).split(" ")) {
        const move = parseSan(at, san);
        if (!move) throw new Error(`${san} is not legal: ${reason.text}`);
        at.play(move);
        last = move.to;
      }
      const change =
        points(at, us) - points(start, us) - (points(at, opposite(us)) - points(start, opposite(us)));
      if (said.theirNew || said.ourNew) {
        expect(at.board.get(last), reason.text).toMatchObject({
          role: said.ourNew ?? said.theirNew,
          color: said.ourNew ? us : opposite(us),
        });
        expect(said.line, reason.text).toMatch(/=[QRBN][+#]?$/);
      } else {
        const { won = "", lost = "" } = reason.params;
        expect(change, reason.text).toBe(worth(String(won)) - worth(String(lost)));
        // The words name the same pieces; next to a piece of yours, pawns that go too are left out.
        const wonWords = said.won ?? said.gain ?? said.swapWon ?? "";
        const lostWords = said.lost ?? said.price ?? "";
        const officers = (text: unknown) =>
          String(text)
            .replace(/\b(?:both of \S+|two) (knight|bishop|rook|queen)s/g, "$1 $1")
            .match(/knight|bishop|rook|queen/g) ?? [];
        expect(officers(wonWords), reason.text).toEqual(officers(won));
        expect(officers(lostWords), reason.text).toEqual(officers(lost));
        if (officers(won).length === 0) expect(worth(wonWords), reason.text).toBe(worth(String(won)));
        if (officers(lost).length === 0) expect(worth(lostWords), reason.text).toBe(worth(String(lost)));
      }
    }
    expect(told.losesLater).toBeGreaterThan(100);
    expect(told.missedWin).toBeGreaterThan(80);
  });
});
