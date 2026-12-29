/**
 * For tests that play against Maia, whose moves are drawn by chance (docs/maia.md): a move that
 * is legal now, whatever it answered, and after which the game goes on.
 */
import { Chess } from "chessops/chess";
import { parseSan } from "chessops/san";
import { makeSquare } from "chessops/util";

/**
 * @param {string[]} sans the game so far, from the usual start
 * @returns {[from: string, to: string]}
 */
export function aLegalMove(sans) {
  const pos = Chess.default();
  for (const san of sans) {
    const move = parseSan(pos, san);
    if (!move) throw new Error(`not a move here: ${san} (${sans.join(" ")})`);
    pos.play(move);
  }
  const pieces = [...pos.allDests()].filter(([from]) => from !== pos.board.kingOf(pos.turn));
  // The king last: its squares include its rooks', for castling.
  const king = pos.board.kingOf(pos.turn);
  for (const [from, dests] of [...pieces, [king, pos.dests(king).diff(pos.board[pos.turn])]])
    for (const to of dests) {
      const after = pos.clone();
      after.play({ from, to });
      const lastRank = to < 8 || to > 55; // it could be a promotion, which asks for a piece
      if (!lastRank && !after.isEnd()) return [makeSquare(from), makeSquare(to)];
    }
  throw new Error(`no move that goes on: ${sans.join(" ")}`);
}
