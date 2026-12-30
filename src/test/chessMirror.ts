/**
 * Test helpers for chess positions (tests only):
 * - the colour-mirrored position (ranks flipped, White and Black swapped):
 *   every rule of chess holds the same way for the other side, so a test
 *   written for White also checks Black;
 * - a brute-force search for forced mates, so a test's "mate in 2" comes from
 *   the rules, not from an engine.
 */
import type { Chess } from "chessops/chess";
import type { NormalMove } from "chessops/types";

const swapCase = (s: string) =>
  [...s].map((c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())).join("");
const mirrorRank = (rank: string) => String(9 - Number(rank));

/** The same position for the other side: ranks flipped, colours swapped. */
export function mirrorFen(fen: string): string {
  const [board = "", turn, castling = "-", ep = "-", half = "0", full = "1"] = fen.trim().split(/\s+/);
  const rows = board.split("/").reverse().map(swapCase).join("/");
  const rights =
    castling === "-"
      ? "-"
      : ["K", "Q", "k", "q"].filter((c) => swapCase(castling).includes(c)).join("") || "-";
  const passant = ep === "-" ? "-" : `${ep[0]}${mirrorRank(ep[1] ?? "1")}`;
  return [rows, turn === "w" ? "b" : "w", rights, passant, half, full].join(" ");
}

/** A UCI move in the mirrored position. */
export function mirrorUci(uci: string): string {
  return uci.replace(/([a-h])([1-8])/g, (_, file: string, rank: string) => `${file}${mirrorRank(rank)}`);
}

/** A coach sentence for the mirrored position: squares flipped, White and Black swapped. */
export function mirrorText(text: string): string {
  return text
    .replace(/([a-h])([1-8])/g, (_, file: string, rank: string) => `${file}${mirrorRank(rank)}`)
    .replace(/\b(White|Black)\b/g, (c) => (c === "White" ? "Black" : "White"))
    .replace(/rank ([1-8])/g, (_, r: string) => `rank ${mirrorRank(r)}`);
}

function legalMoves(pos: Chess): NormalMove[] {
  const moves: NormalMove[] = [];
  for (const [from, dests] of pos.allDests()) {
    const pawn = pos.board.getRole(from) === "pawn";
    for (const to of dests) {
      if (pawn && (to >> 3 === 7 || to >> 3 === 0)) {
        for (const promotion of ["queen", "rook", "bishop", "knight"] as const)
          moves.push({ from, to, promotion });
      } else moves.push({ from, to });
    }
  }
  return moves;
}

/** Whether the side to move can force checkmate within `n` of its own moves (brute force). */
export function forcedMate(pos: Chess, n: number): boolean {
  if (n <= 0) return false;
  for (const move of legalMoves(pos)) {
    const after = pos.clone();
    after.play(move);
    if (after.isCheckmate()) return true;
    if (n === 1 || after.isEnd()) continue;
    const replies = legalMoves(after);
    if (
      replies.every((reply) => {
        const next = after.clone();
        next.play(reply);
        return forcedMate(next, n - 1);
      })
    ) {
      return true;
    }
  }
  return false;
}

/** A text without the move numbers of a line: with the colours swapped it starts with the other side's half. */
export const unnumbered = (text: string) => text.replace(/\b\d+\.+ /g, "");
