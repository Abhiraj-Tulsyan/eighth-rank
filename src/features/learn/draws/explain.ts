/**
 * What a defending move did, in a sentence or two, from Stockfish's
 * evaluations (verdict.ts): the verdict, Stockfish's best reply and what it
 * does on the board, and the move Stockfish preferred for the defender.
 *
 * Only what the board shows is named: "taking your rook" names the piece on
 * that square, "taking the opposition" means the kings stand on one file or
 * rank with one square between them and the defender to move (in a pawn
 * ending), "checkmate" that the reply mates.
 */
import type { Chess } from "chessops/chess";
import { makeSan } from "chessops/san";
import type { Color, NormalMove, Role } from "chessops/types";
import { opposite, parseUci, squareFile, squareRank } from "chessops/util";
import { positionFromFen } from "@/features/game/game";
import { type Evaluation, verdictTitle } from "./verdict";

const NAME: Record<Role, string> = {
  pawn: "pawn",
  knight: "knight",
  bishop: "bishop",
  rook: "rook",
  queen: "queen",
  king: "king",
};

export const sideName = (color: Color): string => (color === "white" ? "White" : "Black");

export type Motif =
  | { kind: "mate" }
  | { kind: "capture"; piece: Role }
  | { kind: "promotion"; piece: Role }
  | { kind: "opposition" }
  | { kind: "none" };

function move(pos: Chess, uci: string): NormalMove {
  const m = parseUci(uci);
  if (!m || !("from" in m) || !pos.isLegal(m)) throw new Error(`not a legal move here: ${uci}`);
  return m;
}

function played(pos: Chess, m: NormalMove): Chess {
  const next = pos.clone();
  next.play(m);
  return next;
}

/** The move in SAN ("Kd7", "Rxb3+", "e8=Q#"). */
export function sanOf(fen: string, uci: string): string {
  const pos = positionFromFen(fen);
  return makeSan(pos, move(pos, uci));
}

/** Only kings and pawns on the board. */
function pawnEnding(pos: Chess): boolean {
  return pos.board.occupied.diff(pos.board.king).diff(pos.board.pawn).isEmpty();
}

/** The kings face each other on a file or rank with one square between, the side to move giving way. */
export function hasOpposition(pos: Chess): boolean {
  const a = pos.board.kingOf("white");
  const b = pos.board.kingOf("black");
  if (a === undefined || b === undefined) return false;
  const files = Math.abs(squareFile(a) - squareFile(b));
  const ranks = Math.abs(squareRank(a) - squareRank(b));
  return (files === 0 && ranks === 2) || (ranks === 0 && files === 2);
}

/** What a reply does, as far as the board shows it. */
export function motifOf(pos: Chess, uci: string): Motif {
  const m = move(pos, uci);
  const next = played(pos, m);
  if (next.isCheckmate()) return { kind: "mate" };
  const taken = pos.board.get(m.to);
  if (taken) return { kind: "capture", piece: taken.role };
  if (m.promotion) return { kind: "promotion", piece: m.promotion };
  if (pos.board.get(m.from)?.role === "king" && pawnEnding(next) && hasOpposition(next)) {
    return { kind: "opposition" };
  }
  return { kind: "none" };
}

function motifText(motif: Motif): string {
  switch (motif.kind) {
    case "mate":
      return ": checkmate";
    case "capture":
      return `, taking your ${NAME[motif.piece]}`;
    case "promotion":
      return `: the pawn becomes a ${NAME[motif.piece]}`;
    case "opposition":
      return ", taking the opposition";
    case "none":
      return "";
  }
}

export interface MoveReview {
  /** The move judged and Stockfish's best reply to it (UCI). */
  move: string;
  reply: string | null;
  /** The move Stockfish preferred for the defender (UCI), when it was asked. */
  preferred: string | null;
  holds: boolean;
  /** "Stockfish: still a draw (+0.2)", "Stockfish: this loses (mate in 6)". */
  title: string;
  /** "After Ke7, Stockfish's best reply is Ke5, taking the opposition." (empty without a reply) */
  reason: string;
  /** "Stockfish preferred Kd6." (empty when not asked, or the same move) */
  preferredText: string;
  /** Stockfish's evaluation of the position the move left. */
  evaluation: Evaluation | null;
}

/**
 * The review of `uci`, played in `fenBefore` by the side to move there:
 * `held` is the verdict, `after` Stockfish's evaluation of the position the
 * move left (its best move is the reply), `before` of the position it was
 * played in (its best move is the one preferred), when asked for.
 */
export function reviewMove(
  fenBefore: string,
  uci: string,
  held: boolean,
  after: Evaluation | null,
  before: Evaluation | null,
): MoveReview {
  const pos = positionFromFen(fenBefore);
  const defender = pos.turn;
  const m = move(pos, uci);
  const san = makeSan(pos, m);
  const next = played(pos, m);
  const reply = after?.best && next.isLegal(parseUci(after.best) as NormalMove) ? after.best : null;
  const reason = reply
    ? `After ${san}, Stockfish's best reply is ${makeSan(next, move(next, reply))}${motifText(motifOf(next, reply))}.`
    : "";
  const preferred = before?.best ?? null;
  const preferredText =
    preferred && preferred !== uci && pos.isLegal(parseUci(preferred) as NormalMove)
      ? `Stockfish preferred ${makeSan(pos, move(pos, preferred))}.`
      : "";
  return {
    move: uci,
    reply,
    preferred,
    holds: held,
    title: verdictTitle(held, after, opposite(defender)),
    reason,
    preferredText,
    evaluation: after,
  };
}
