/**
 * Playing an endgame position against the computer, judged by the rules of
 * chess. Pure functions on plain data; the computer's move comes from an
 * engine passed in, so tests can use a fake one.
 *
 * Goals (`EndgameGoal`):
 * - mate: checkmate the other side. Any draw (stalemate, insufficient
 *   material, threefold repetition, the 50-move rule) fails.
 * - promotion: promote a pawn to a piece the other side cannot win back: no
 *   capture of the new piece is legal, or every capture can be taken back.
 *   Leaving the other side only its king against your queen or rook counts
 *   too (see win). Fails on a draw, or when the other side captures, you have
 *   no pawn left, and taking back does not leave it a bare king.
 * - win: checkmate, or leave the other side only its king while you keep a
 *   queen or a rook (K+Q and K+R against K are forced mates; judged when it is
 *   your move, so the piece cannot be taken first). Fails on a draw, when you
 *   no longer have enough material to mate, or when the other side promotes a
 *   pawn you cannot capture at once.
 * - draw N: do not lose for N of your moves. Succeeds on a draw by the rules,
 *   or when you have made N moves and, after the reply, your material
 *   (pawn 1, knight 3, bishop 3, rook 5, queen 9) compared with the other
 *   side's is no worse than at the start. Fails if you are checkmated, or
 *   when that comparison has got worse.
 *
 * Draws follow the Play page: threefold repetition and the 50-move rule end
 * the game at once.
 */
import type { Chess } from "chessops/chess";
import type { NormalMove } from "chessops/types";
import { opposite, parseSquare, squareRank } from "chessops/util";
import type { SearchRequest } from "@/engine/engineService";
import {
  type Color,
  currentPosition,
  type Game,
  type GameOutcome,
  newGame,
  outcomeOf,
  outcomeReason,
  playMove,
  playUci,
  type Role,
  type SquareName,
} from "@/features/game/game";
import type { EndgamePosition } from "./endgames";

export interface EndgameSession {
  position: EndgamePosition;
  game: Game;
}

export type SuccessReason = "checkmate" | "promoted" | "won" | "held" | "draw";
export type FailureReason = "checkmated" | "draw" | "pawnLost" | "opponentPromoted" | "cannotWin" | "notHeld";

export type Verdict =
  | { status: "playing" }
  | { status: "success"; reason: SuccessReason; outcome?: GameOutcome }
  | { status: "failure"; reason: FailureReason; outcome?: GameOutcome };

/** How long the computer thinks per move. */
export const COMPUTER_MOVETIME_MS = 300;

const VALUES: Record<Role, number> = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9, king: 0 };

export function startSession(position: EndgamePosition): EndgameSession {
  return { position, game: newGame(position.fen) };
}

/** The side that made move number `ply` (0-based) of the session. */
function moverOf(game: Game, ply: number): Color {
  const first: Color = game.startFen.split(" ")[1] === "b" ? "black" : "white";
  return ply % 2 === 0 ? first : opposite(first);
}

/** How many moves the learner has made. */
export function learnerMoves(s: EndgameSession): number {
  return s.game.moves.filter((_, ply) => moverOf(s.game, ply) === s.position.learner).length;
}

/** `color`'s material minus the other side's, in pawns. */
export function materialBalance(pos: Chess, color: Color): number {
  let total = 0;
  for (const [, piece] of pos.board) total += (piece.color === color ? 1 : -1) * VALUES[piece.role];
  return total;
}

/** Legal moves of the side to move that land on `square` (pawns reaching the last rank promote to a queen). */
function movesTo(pos: Chess, square: number): NormalMove[] {
  const moves: NormalMove[] = [];
  for (const [from, dests] of pos.allDests()) {
    if (!dests.has(square)) continue;
    const pawn = pos.board.get(from)?.role === "pawn";
    const lastRank = squareRank(square) === 0 || squareRank(square) === 7;
    moves.push(pawn && lastRank ? { from, to: square, promotion: "queen" } : { from, to: square });
  }
  return moves;
}

/** `color` has a queen or a rook, and the other side only its king: a forced mate. */
function bareKingAgainstMajor(pos: Chess, color: Color): boolean {
  const major = pos.board.pieces(color, "queen").union(pos.board.pieces(color, "rook")).nonEmpty();
  return major && pos.board[opposite(color)].size() === 1;
}

/** The piece on `square` can be captured by the side to move, and not taken back. */
function canBeWonBack(pos: Chess, square: number): boolean {
  return movesTo(pos, square).some((capture) => {
    const after = pos.clone();
    after.play(capture);
    return movesTo(after, square).length === 0;
  });
}

const success = (reason: SuccessReason, outcome?: GameOutcome): Verdict =>
  outcome ? { status: "success", reason, outcome } : { status: "success", reason };
const failure = (reason: FailureReason, outcome?: GameOutcome): Verdict =>
  outcome ? { status: "failure", reason, outcome } : { status: "failure", reason };

/** Whether the goal has been reached, has failed, or play goes on. */
export function verdict(s: EndgameSession): Verdict {
  const { game, position } = s;
  const learner = position.learner;
  const outcome = outcomeOf(game, "play");
  if (outcome) {
    if (outcome.kind === "checkmate") {
      return outcome.winner === learner ? success("checkmate", outcome) : failure("checkmated", outcome);
    }
    return position.goal.kind === "draw" ? success("draw", outcome) : failure("draw", outcome);
  }

  const pos = currentPosition(game);
  const last = game.moves.at(-1);
  const lastBy = last ? moverOf(game, game.moves.length - 1) : null;
  const lastSquare = last ? (parseSquare(last.to) as number) : -1;
  const promoted = last !== undefined && last.uci.length === 5;
  const opponent = opposite(learner);

  switch (position.goal.kind) {
    case "mate":
      return { status: "playing" };
    case "promotion": {
      if (promoted && lastBy === learner && !canBeWonBack(pos, lastSquare)) return success("promoted");
      if (pos.turn === learner && bareKingAgainstMajor(pos, learner)) return success("won");
      const captured = lastBy === opponent && last?.san.includes("x");
      if (captured && pos.board.pieces(learner, "pawn").isEmpty()) {
        // Taking the capturing piece back can still leave a bare king (a rook gave itself for the pawn).
        const takeBackWins = movesTo(pos, lastSquare).some((capture) => {
          const after = pos.clone();
          after.play(capture);
          return bareKingAgainstMajor(after, learner);
        });
        if (!takeBackWins) return failure("pawnLost");
      }
      return { status: "playing" };
    }
    case "win": {
      if (promoted && lastBy === opponent && movesTo(pos, lastSquare).length === 0) {
        return failure("opponentPromoted");
      }
      if (pos.hasInsufficientMaterial(learner)) return failure("cannotWin");
      if (pos.turn === learner && bareKingAgainstMajor(pos, learner)) return success("won");
      return { status: "playing" };
    }
    case "draw": {
      if (pos.turn !== learner || learnerMoves(s) < position.goal.moves) return { status: "playing" };
      const start = materialBalance(currentPosition(newGame(game.startFen)), learner);
      return materialBalance(pos, learner) >= start ? success("held") : failure("notHeld");
    }
  }
}

/** True while it is the learner's move and the goal is still open. */
export function learnerToMove(s: EndgameSession): boolean {
  return verdict(s).status === "playing" && currentPosition(s.game).turn === s.position.learner;
}

/** True while it is the computer's move and the goal is still open. */
export function computerToMove(s: EndgameSession): boolean {
  return verdict(s).status === "playing" && currentPosition(s.game).turn !== s.position.learner;
}

/** The learner plays from→to (with `promotion` for a pawn reaching the last rank); null if not allowed. */
export function playLearnerMove(
  s: EndgameSession,
  from: SquareName,
  to: SquareName,
  promotion?: Role,
): EndgameSession | null {
  if (!learnerToMove(s)) return null;
  const game = playMove(s.game, from, to, promotion, "play");
  return game ? { ...s, game } : null;
}

/** Anything that finds a move: the engine connection, or a fake in tests. */
export interface MoveFinder {
  bestMove(request: SearchRequest): Promise<string | null>;
}

export class ComputerMoveError extends Error {
  override name = "ComputerMoveError";
}

/** Asks the engine for the computer's move and plays it. */
export async function computerReply(s: EndgameSession, engine: MoveFinder): Promise<EndgameSession> {
  if (!computerToMove(s)) return s;
  const uci = await engine.bestMove({
    startFen: s.game.startFen,
    moves: s.game.moves.map((m) => m.uci),
    limits: { movetime: COMPUTER_MOVETIME_MS },
  });
  if (!uci) throw new ComputerMoveError("the engine found no move");
  const game = playUci(s.game, uci, "play");
  if (!game) throw new ComputerMoveError(`the engine sent a move that is not legal here: ${uci}`);
  return { ...s, game };
}

/** The verdict in a few words, for the panel. */
export function describeVerdict(v: Verdict): string {
  if (v.status === "playing") return "";
  if (v.outcome && v.reason === "draw") return outcomeReason(v.outcome);
  const words: Record<SuccessReason | FailureReason, string> = {
    checkmate: "Checkmate",
    promoted: "Promoted",
    won: "Won",
    held: "Draw held",
    draw: "Draw",
    checkmated: "Checkmated",
    pawnLost: "Pawn lost",
    opponentPromoted: "The pawn promoted",
    cannotWin: "Not enough material to mate",
    notHeld: "Material lost",
  };
  return words[v.reason];
}
