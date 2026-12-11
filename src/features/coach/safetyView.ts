/**
 * The safety view: on the board, your pieces that can be taken for free and
 * the opponent's threats as arrows. "Free" is exactly what the static
 * exchange says: taking the piece wins the opponent material (SEE > 0), with
 * only legal captures counted. Threats are the opponent's mates in one and
 * those winning captures, asked as if it were the opponent's move (a pass
 * when it is yours; nothing while you are in check, since you cannot pass).
 */
import type { Color } from "chessops/types";
import { makeSquare, opposite } from "chessops/util";
import type { SquareSvg } from "@/features/board/Board";
import { positionFromFen, type SquareName, standardUci } from "@/features/game/game";
import { findThreats, withTurn } from "./threats";

export interface SafetyThreat {
  from: SquareName;
  to: SquareName;
  /** A capture that wins material, or a checkmate in one. */
  kind: "capture" | "mate";
}

export interface SafetyView {
  /** Your pieces the opponent wins material by taking. */
  free: SquareName[];
  /** The opponent's threats, as arrows (a capture's arrow points at the piece it takes). */
  threats: SafetyThreat[];
}

const NOTHING: SafetyView = Object.freeze({ free: [], threats: [] }) as SafetyView;

/** The safety view for `you` in the position `fen` (nothing once the game is over or the FEN is broken). */
export function safetyView(fen: string, you: Color): SafetyView {
  let pos: ReturnType<typeof positionFromFen>;
  try {
    pos = positionFromFen(fen);
  } catch {
    return NOTHING;
  }
  if (pos.isEnd()) return NOTHING;
  const them = opposite(you);
  const mover = withTurn(pos, them);
  if (!mover) return NOTHING;
  const free: SquareName[] = [];
  const threats: SafetyThreat[] = [];
  const seen = new Set<string>();
  for (const threat of findThreats(pos, them)) {
    const from = makeSquare(threat.move.from);
    if (threat.kind === "mate") {
      const uci = standardUci(mover, threat.move);
      const to = uci.slice(2, 4) as SquareName;
      if (!seen.has(`${from}${to}`)) threats.push({ from, to, kind: "mate" });
      seen.add(`${from}${to}`);
    } else {
      const to = makeSquare(threat.target);
      free.push(to);
      if (!seen.has(`${from}${to}`)) threats.push({ from, to, kind: "capture" });
      seen.add(`${from}${to}`);
    }
  }
  return { free, threats };
}

/** The mark on a piece that can be taken for free: a red ring, above the piece. */
export function freeMark(square: SquareName): SquareSvg {
  return {
    square,
    above: true,
    svg:
      `<g data-safety="free" data-square="${square}">` +
      `<circle cx="50" cy="50" r="44" fill="none" stroke="#e03131" stroke-width="7" stroke-dasharray="15 8" opacity="0.95"/>` +
      `</g>`,
  };
}
